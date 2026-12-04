import * as XLSX from 'xlsx';
import { parsedFromFields, type ParsedQuestion } from '../core/textParser';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type Question } from '../db/types';
import { letterOf } from '../core/shuffle';
import { chapterPathName } from '../components/chapterUtils';
import { downloadBlob } from './qbank';

/**
 * Excel / CSV 模板列：
 * 题型 | 题干 | 选项A … 选项H | 答案 | 解析 | 章节 | 标签 | 难度
 * - 章节用 “/” 分隔多级，如 “第一章/第二节”
 * - 多选答案写 “ABD”；判断写 “对/错”；填空多空用 “；” 分隔，等价答案用 “|”
 */

const OPTION_KEYS = 'ABCDEFGH'.split('');

/** 防范电子表格公式注入（CSV / Excel Formula Injection） */
export function sanitizeSpreadsheetCell(value: string): string {
  if (!value) return '';
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function pick(row: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v);
  }
  return '';
}

/** 去掉 Excel 选项列里多余的“A. / A、 / (A)”重复前缀（避免渲染成 A. A. 内容） */
function stripOptionPrefix(text: string, letter: string): string {
  const re = new RegExp(`^\\s*[（(]?[${letter}${letter.toLowerCase()}]\\s*(?:[)）]\\s*[.、．:：]?|[.、．:：])\\s*`);
  return text.replace(re, '').trim();
}

export function rowsToParsed(rows: Record<string, unknown>[], fallbackChapter?: string): ParsedQuestion[] {
  const out: ParsedQuestion[] = [];
  rows.forEach((raw, i) => {
    // 统一去掉表头空白
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) row[k.trim()] = v;
    const stem = pick(row, '题干', '题目', '问题', 'stem', 'question');
    if (!stem) return;
    const options = OPTION_KEYS.map((L) => {
      const val = pick(row, `选项${L}`, `选项 ${L}`, L, L.toLowerCase(), `option${L}`, `Option ${L}`, `Option${L}`);
      return val ? stripOptionPrefix(val, L) : '';
    });
    const chapRaw = pick(row, '章节', 'chapter');
    const chapterPath = chapRaw
      ? chapRaw
          .split(/[/>＞／]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : fallbackChapter
        ? [fallbackChapter]
        : [];
    out.push(
      parsedFromFields({
        type: pick(row, '题型', '类型', 'type') || (fallbackChapter && /单选|多选|判断|填空|简答/.test(fallbackChapter) ? fallbackChapter : ''),
        stem,
        options,
        answer: pick(row, '答案', '正确答案', '参考答案', 'answer'),
        analysis: pick(row, '解析', '答案解析', '试题解析', '题目解析', '分析', '详解', 'analysis'),
        tags: pick(row, '标签', '知识点', 'tags'),
        difficulty: pick(row, '难度', 'difficulty'),
        chapterPath,
        line: i + 2, // 第 1 行是表头
      }),
    );
  });
  return out;
}

export async function parseSpreadsheet(file: File): Promise<ParsedQuestion[]> {
  const buf = await file.arrayBuffer();
  const isCsv = /\.csv$/i.test(file.name);
  const wb = isCsv
    ? XLSX.read(new TextDecoder(detectCsvEncoding(buf)).decode(buf), { type: 'string' })
    : XLSX.read(buf, { type: 'array' });
  const all: ParsedQuestion[] = [];
  const multiSheet = wb.SheetNames.length > 1;
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: false });
    if (!rows.length) continue;
    const fallback = multiSheet && !/^Sheet\d+$/i.test(name.trim()) ? name.trim() : undefined;
    all.push(...rowsToParsed(rows, fallback));
  }
  return all;
}

/** Excel 另存的 CSV 常是 GBK，简单探测：UTF-8 解码失败则用 GBK */
function detectCsvEncoding(buf: ArrayBuffer): string {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return 'utf-8';
  } catch {
    return 'gbk';
  }
}

function formatExcelAnswer(q: Question): string {
  if (q.type === 'single' || q.type === 'multiple') {
    return q.options
      .map((o, i) => (q.answer.includes(o.id) ? letterOf(i) : null))
      .filter(Boolean)
      .join('');
  }
  if (q.type === 'judge') return q.answer[0] === 'true' ? '对' : q.answer[0] === 'false' ? '错' : '';
  if (q.type === 'fill') return q.answer.join('；');
  if (q.type === 'subjective') return q.answer[0] ?? '';
  return '';
}

/** 导出选定题库为与导入模板完全兼容的 Excel (.xlsx) */
export async function exportExcel(bankIds: string[], filename: string) {
  const banks = (await db.banks.bulkGet(bankIds)).filter((b): b is NonNullable<typeof b> => !!b);
  const ids = banks.map((b) => b.id);
  const [chapters, questions] = await Promise.all([
    db.chapters.where('bankId').anyOf(ids).toArray(),
    db.questions.where('bankId').anyOf(ids).toArray(),
  ]);
  const bankNames = new Map(banks.map((b) => [b.id, b.name]));
  const header = ['题型', '题干', ...OPTION_KEYS.map((L) => `选项${L}`), '答案', '解析', '章节', '标签', '难度'];
  const rows: (string | number)[][] = [header];

  const parentMap = new Map(questions.filter((q) => q.type === 'material').map((q) => [q.id, q]));
  const sorted = questions.filter((q) => q.type !== 'material').sort((a, b) => a.createdAt - b.createdAt);
  for (const q of sorted) {
    const parent = q.parentId ? parentMap.get(q.parentId) : undefined;
    const chap = chapterPathName(chapters, q.chapterId ?? parent?.chapterId ?? null);
    const chapFull = banks.length > 1 ? `${bankNames.get(q.bankId) ?? ''}/${chap === '未分类' ? '' : chap}`.replace(/\/$/, '') : chap === '未分类' ? '' : chap;
    const fullStem = parent ? `【材料】${parent.stem.trim()}\n\n${q.stem}` : q.stem;
    const opts = OPTION_KEYS.map((_, i) => sanitizeSpreadsheetCell(q.options[i]?.text ?? ''));
    rows.push([
      QUESTION_TYPE_LABEL[q.type].replace(/题$/, ''),
      sanitizeSpreadsheetCell(fullStem),
      ...opts,
      sanitizeSpreadsheetCell(formatExcelAnswer(q)),
      sanitizeSpreadsheetCell(q.analysis),
      sanitizeSpreadsheetCell(chapFull),
      sanitizeSpreadsheetCell(q.tags.join(', ')),
      q.difficulty,
    ]);
  }

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = header.map((h) => ({ wch: h === '题干' || h === '解析' ? 38 : h.startsWith('选项') ? 18 : 12 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '题目');
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  return downloadBlob(blob, filename);
}

export async function downloadTemplate() {
  const header = ['题型', '题干', '选项A', '选项B', '选项C', '选项D', '选项E', '答案', '解析', '章节', '标签', '难度'];
  const rows = [
    header,
    ['单选', '中国的首都是？', '上海', '北京', '广州', '深圳', '', 'B', '北京是中华人民共和国首都。', '常识/地理', '基础', 1],
    ['多选', '下列属于质数的是？', '2', '3', '4', '5', '', 'ABD', '4 = 2×2，不是质数。', '数学/数论', '高频', 2],
    ['判断', '水的沸点在标准大气压下是 100℃。', '', '', '', '', '', '对', '', '常识/物理', '', 1],
    ['填空', '勾股定理：$a^2 + b^2 = $ ____', '', '', '', '', '', 'c^2|c²', '', '数学/几何', '公式', 2],
    ['简答', '简述 TCP 三次握手的过程。', '', '', '', '', '', 'SYN → SYN+ACK → ACK', '建立可靠连接、同步序列号。', '计算机/网络', '面试', 3],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = header.map((h) => ({ wch: h === '题干' || h === '解析' ? 36 : 12 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '题目');
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  return downloadBlob(blob, '题库导入模板.xlsx');
}
