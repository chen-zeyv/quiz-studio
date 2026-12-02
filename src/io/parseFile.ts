import { uid } from '../core/id';
import { applyDetachedAnswers, parseQuestionText, type ParsedQuestion } from '../core/textParser';
import { simpleJsonToParsed, type QBankData } from './qbank';

export const SUPPORTED_FILE_ACCEPT = '.docx,.pdf,.xlsx,.xls,.csv,.ods,.md,.markdown,.txt,.json,.zip,.qbank';

export interface ParsedFileEntry {
  id: string;
  fileName: string;
  baseName: string;
  format: string;
  size: number;
  selected: boolean;
  kind: 'questions' | 'qbank';
  items: ParsedQuestion[];
  /** Word / PDF / Markdown / TXT 提取的原始文本，支持用户在导入前微调 */
  rawText?: string;
  /** 可选独立粘贴的答案区文本 */
  detachedAnswerText?: string;
  /** 文档级提示（如扫描版 PDF 提醒、图片数） */
  docWarnings: string[];
  stagedMediaHashes?: string[];
  metaHint?: string;
  qbankFile?: File;
  qbankData?: QBankData;
  error?: string;
}

export function stripExt(fileName: string): string {
  return fileName.replace(/\.qbank\.zip$/i, '').replace(/\.[^.]+$/, '');
}

export function formatOf(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.qbank.zip')) return 'qbank.zip';
  const m = lower.match(/\.([^.]+)$/);
  return m ? m[1] : 'txt';
}

export function countParsedItems(items: ParsedQuestion[]): number {
  let n = 0;
  const walk = (list: ParsedQuestion[]) =>
    list.forEach((p) => {
      if (p.type !== 'material') n++;
      walk(p.children);
    });
  walk(items);
  return n;
}

export function collectItemWarnings(items: ParsedQuestion[]): string[] {
  const out: string[] = [];
  const walk = (list: ParsedQuestion[]) =>
    list.forEach((p) => {
      p.warnings.forEach((w) => out.push(`${p.line ? `第 ${p.line} 行` : ''}「${p.stem.slice(0, 16)}」${w}`));
      walk(p.children);
    });
  walk(items);
  return out;
}

/** 重新用文本切题（用户在预览区手动修改了提取文本或附加了独立答案区时调用） */
export function reparseEntryText(entry: ParsedFileEntry, rawText: string, detachedAnswerText?: string): ParsedFileEntry {
  const parsed = parseQuestionText(rawText);
  const ansText = detachedAnswerText !== undefined ? detachedAnswerText : (entry.detachedAnswerText ?? '');
  const items = ansText.trim() ? applyDetachedAnswers(parsed.items, ansText).items : parsed.items;
  return { ...entry, rawText, detachedAnswerText: ansText, items };
}

/** 统一解析单个上传文件（重型解析库 mammoth / pdfjs / xlsx 均按需动态加载） */
export async function parseUploadedFile(file: File): Promise<ParsedFileEntry> {
  const base: ParsedFileEntry = {
    id: uid(),
    fileName: file.name,
    baseName: stripExt(file.name),
    format: formatOf(file.name),
    size: file.size,
    selected: true,
    kind: 'questions',
    items: [],
    docWarnings: [],
  };
  const lower = file.name.toLowerCase();

  try {
    if (lower.endsWith('.zip') || lower.endsWith('.qbank')) {
      return { ...base, kind: 'qbank', qbankFile: file, metaHint: '迁移包（导入时按 UUID 增量合并）' };
    }

    if (lower.endsWith('.doc')) {
      return { ...base, selected: false, error: '暂不支持旧版 .doc 二进制格式，请在 Word/WPS 中「另存为 .docx」后再导入' };
    }

    if (lower.endsWith('.docx')) {
      const { extractDocx } = await import('./documents');
      const doc = await extractDocx(file);
      const parsed = parseQuestionText(doc.text);
      return {
        ...base,
        rawText: doc.text,
        items: parsed.items,
        docWarnings: doc.warnings,
        stagedMediaHashes: doc.stagedMediaHashes,
        metaHint: doc.imageCount ? `Word 文档 · 含 ${doc.imageCount} 张图` : 'Word 文档',
      };
    }

    if (lower.endsWith('.pdf')) {
      const { extractPdf } = await import('./documents');
      const doc = await extractPdf(file);
      const parsed = parseQuestionText(doc.text);
      return {
        ...base,
        rawText: doc.text,
        items: parsed.items,
        docWarnings: doc.warnings,
        metaHint: doc.pageCount ? `PDF · 共 ${doc.pageCount} 页` : 'PDF 文档',
      };
    }

    if (/\.(xlsx|xls|csv|ods)$/.test(lower)) {
      const { parseSpreadsheet } = await import('./spreadsheet');
      const items = await parseSpreadsheet(file);
      return { ...base, items, metaHint: '电子表格' };
    }

    if (/\.(md|markdown|txt)$/.test(lower)) {
      const text = await file.text();
      const parsed = parseQuestionText(text);
      return { ...base, rawText: text, items: parsed.items, metaHint: '文本 / Markdown' };
    }

    if (lower.endsWith('.json')) {
      const json = JSON.parse(await file.text());
      if (json && json.format === 'qbank') {
        return { ...base, kind: 'qbank', qbankData: json as QBankData, metaHint: 'qbank 备份（增量合并）' };
      }
      const list = Array.isArray(json) ? json : Array.isArray(json?.questions) ? json.questions : null;
      if (!list) throw new Error('无法识别的 JSON 结构：应为题目数组或 qbank 数据文件');
      return { ...base, items: simpleJsonToParsed(list), metaHint: 'JSON 题单' };
    }

    if (lower.endsWith('.apkg')) {
      return { ...base, selected: false, error: 'Anki 牌组 (.apkg) 兼容计划在 Phase 3 支持' };
    }

    return { ...base, selected: false, error: `暂不支持 .${base.format} 格式` };
  } catch (e) {
    return { ...base, selected: false, error: (e as Error).message || '文件解析失败' };
  }
}
