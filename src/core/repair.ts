import type { Question } from '../db/types';
import { letterOf } from './shuffle';

const LEAK_FALSE_PREFIX = /(?:图|表|式|第|选项|维生素|附录|方案)\s*$/;
const LEAK_ANY_CHOICE = /[（(\[【]\s*([A-Ha-hＡ-Ｈａ-ｈ](?:[\s,，、]*[A-Ha-hＡ-Ｈａ-ｈ])*)\s*[)）\]】]/g;
const LEAK_START_CHOICE = /^[（(\[【]\s*([A-Ha-hＡ-Ｈａ-ｈ](?:[\s,，、]*[A-Ha-hＡ-Ｈａ-ｈ])*)\s*[)）\]】]\s*/;
const LEAK_END_AFTER_EMPTY = /([（(]\s*[)）])\s*([A-Ha-hＡ-Ｈａ-ｈ](?:[\s,，、]*[A-Ha-hＡ-Ｈａ-ｈ])*)(\s*[。？?！!：:．.]?)(?=\s*(?:\n|$))/;

const LEAK_START_JUDGE = /^[（(\[【]\s*(对|错|正确|错误|√|×|✓|✗|✔|✘|T|F|t|f|是|否)\s*[)）\]】]\s*/;
const LEAK_LINE_END_JUDGE = /[（(\[【]\s*(对|错|正确|错误|√|×|✓|✗|✔|✘|T|F|t|f|是|否)\s*[)）\]】](\s*[。？?！!．.]?)(?=\s*(?:\n|$))/;
const LEAK_TRAILING_JUDGE_WORD = /\s*(对|错|√|×|✓|✗)\s*$/;
const LEAK_JUDGE_TRUE = /^(对|正确|√|✓|✔|t|是)$/i;
const LEAK_JUDGE_FALSE = /^(错|错误|×|✗|✘|f|否)$/i;

/** 误切的大题分组标题（如“判断对错题（每题1分，共10题10分）”“一、单项选择题”“3. 多选题（共10题）”） */
const RE_FAKE_SECTION_TITLE =
  /^(?:(?:[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十]+[)）]\s*[、.．]?|\d{1,2}\s*[.、．)）:：])\s*)?(?:单项选择|多项选择|不定项选择|不定项|单选|多选|判断对错|判断正误|判断|是非|填空|简答|论述|材料分析|案例分析|计算|问答|主观)题?\s*(?:[（(【\[][^）)\]】]{0,60}[）)\]】])?\s*[：:。.]?\s*$/;

function normalizeChoiceLetters(raw: string): string {
  return Array.from(
    new Set(
      raw
        .replace(/[Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .toUpperCase()
        .replace(/[^A-H]/g, '')
        .split(''),
    ),
  )
    .sort()
    .join('');
}

/** 清洗题干中残留的答案泄题与超长空白括号，保持原题语义不变 */
export function cleanLeakedStem(q: Question): string {
  let stem = q.stem;
  if (!stem) return stem;

  if (q.type === 'single' || q.type === 'multiple') {
    const ansLetters = q.options
      .map((o, idx) => (q.answer.includes(o.id) ? letterOf(idx) : null))
      .filter((x): x is string => !!x)
      .sort()
      .join('');
    if (ansLetters) {
      // 1) 空括号外紧跟答案字母（“……说明（）A。”）
      const afterEmpty = stem.match(LEAK_END_AFTER_EMPTY);
      if (afterEmpty && afterEmpty.index !== undefined && normalizeChoiceLetters(afterEmpty[2]) === ansLetters) {
        stem = `${stem.slice(0, afterEmpty.index)}（　）${afterEmpty[3] ?? ''}${stem.slice(afterEmpty.index + afterEmpty[0].length)}`;
      } else {
        // 2) 句首泄题括号（“（B）下列关于……”）
        const startM = stem.match(LEAK_START_CHOICE);
        if (startM && normalizeChoiceLetters(startM[1]) === ansLetters && stem.slice(startM[0].length).trim().length >= 4) {
          stem = stem.slice(startM[0].length);
        } else {
          // 3) 句尾 / 多行首行尾 / 句中唯一匹配
          const matches = Array.from(stem.matchAll(LEAK_ANY_CHOICE)).filter((m) => {
            const idx = m.index ?? 0;
            if (LEAK_FALSE_PREFIX.test(stem.slice(0, idx))) return false;
            return normalizeChoiceLetters(m[1]) === ansLetters;
          });
          if (matches.length === 1 && matches[0].index !== undefined) {
            const m = matches[0];
            stem = `${stem.slice(0, m.index)}（　）${stem.slice(m.index + m[0].length)}`;
          } else if (matches.length > 1) {
            const endOne = matches.find((m) => m.index !== undefined && /^\s*[。？?！!：:．.]?\s*(?:\n|$)/.test(stem.slice(m.index + m[0].length)));
            if (endOne && endOne.index !== undefined) {
              stem = `${stem.slice(0, endOne.index)}（　）${stem.slice(endOne.index + endOne[0].length)}`;
            }
          }
        }
      }
    }
  } else if (q.type === 'judge') {
    const expected = q.answer[0];
    const startM = stem.match(LEAK_START_JUDGE);
    if (startM && stem.slice(startM[0].length).trim().length >= 4) {
      const matched = LEAK_JUDGE_TRUE.test(startM[1]) ? 'true' : LEAK_JUDGE_FALSE.test(startM[1]) ? 'false' : null;
      if (!expected || matched === expected) {
        stem = stem.slice(startM[0].length);
      }
    }
    const endM = stem.match(LEAK_LINE_END_JUDGE);
    if (endM && endM.index !== undefined) {
      const matched = LEAK_JUDGE_TRUE.test(endM[1]) ? 'true' : LEAK_JUDGE_FALSE.test(endM[1]) ? 'false' : null;
      if (!expected || matched === expected) {
        stem = `${stem.slice(0, endM.index)}（　）${endM[2] ?? ''}${stem.slice(endM.index + endM[0].length)}`;
      }
    }
    const tailM = stem.match(LEAK_TRAILING_JUDGE_WORD);
    if (tailM && tailM.index !== undefined) {
      const matched = LEAK_JUDGE_TRUE.test(tailM[1]) ? 'true' : LEAK_JUDGE_FALSE.test(tailM[1]) ? 'false' : null;
      const head = stem.slice(0, tailM.index).trimEnd();
      if (head.length >= 4 && (!expected || matched === expected)) {
        stem = head;
      }
    }
  }

  // 规整超长空白括号（Word/PDF 常见问题）
  stem = stem.replace(/[（(]\s{3,}[)）]/g, '（　　）');
  return stem;
}

/** 去除选项正文前残留的自身字母前缀（如选项 A 的文本以 "A. " / "A、" / "(A) " 开头），保持 option.id 不变 */
export function cleanOptionPrefixes(q: Question): { options: Question['options']; changed: boolean } {
  if (q.type !== 'single' && q.type !== 'multiple') return { options: q.options, changed: false };
  let changed = false;
  const next = q.options.map((o, idx) => {
    const letter = letterOf(idx);
    const re = new RegExp(`^\\s*(?:[（(]?[${letter}${letter.toLowerCase()}]\\s*(?:[)）]\\s*[.、．:：]?|[.、．:：])\\s*)`);
    const stripped = o.text.replace(re, '').trim();
    if (stripped && stripped !== o.text) {
      changed = true;
      return { ...o, text: stripped };
    }
    return o;
  });
  return { options: next, changed };
}

/** 判断某条记录是否为误切入库的大题标题假题（仅匹配无答案、无选项、无解析、无子题的纯标题） */
export function isFakeSectionQuestion(q: Question, parentIdsWithChildren: Set<string>): boolean {
  if (q.parentId || parentIdsWithChildren.has(q.id)) return false;
  if (q.options.length > 0) return false;
  if (q.answer.some((a) => a.trim().length > 0)) return false;
  if (q.analysis.trim().length > 0) return false;
  const stem = q.stem.trim();
  if (!stem || stem.length > 80) return false;
  return RE_FAKE_SECTION_TITLE.test(stem);
}

/** 判断是否为空白废题 */
export function isEmptyJunkQuestion(q: Question, parentIdsWithChildren: Set<string>): boolean {
  if (q.type === 'material' || parentIdsWithChildren.has(q.id)) return false;
  return q.stem.trim() === '' && q.options.every((o) => !o.text.trim()) && q.answer.every((a) => !a.trim());
}

export interface StemFixItem {
  id: string;
  before: string;
  after: string;
}

export interface OptionFixItem {
  id: string;
  stem: string;
  beforeOptions: string[];
  afterOptions: string[];
}

export interface RemoveFixItem {
  id: string;
  stem: string;
  reason: 'section_header' | 'empty';
}

export interface BankRepairPlan {
  stemFixes: StemFixItem[];
  optionFixes: OptionFixItem[];
  removals: RemoveFixItem[];
}

export function analyzeBankRepair(questions: Question[]): BankRepairPlan {
  const parentIdsWithChildren = new Set<string>();
  for (const q of questions) {
    if (q.parentId) parentIdsWithChildren.add(q.parentId);
  }

  const stemFixes: StemFixItem[] = [];
  const optionFixes: OptionFixItem[] = [];
  const removals: RemoveFixItem[] = [];

  for (const q of questions) {
    if (isEmptyJunkQuestion(q, parentIdsWithChildren)) {
      removals.push({ id: q.id, stem: '（空题干废题）', reason: 'empty' });
      continue;
    }
    if (isFakeSectionQuestion(q, parentIdsWithChildren)) {
      removals.push({ id: q.id, stem: q.stem.trim(), reason: 'section_header' });
      continue;
    }
    const cleanedStem = cleanLeakedStem(q);
    if (cleanedStem !== q.stem) {
      stemFixes.push({ id: q.id, before: q.stem, after: cleanedStem });
    }
    const optRes = cleanOptionPrefixes(q);
    if (optRes.changed) {
      optionFixes.push({
        id: q.id,
        stem: cleanedStem,
        beforeOptions: q.options.map((o) => o.text),
        afterOptions: optRes.options.map((o) => o.text),
      });
    }
  }

  return { stemFixes, optionFixes, removals };
}

export interface RepairSelection {
  fixLeakedStem: boolean;
  fixOptionPrefix: boolean;
  removeFakeQuestions: boolean;
}

/** 按用户勾选的修复项生成原地更新列表（保留原 id 与 option.id）和待删除废题 ID 列表 */
export function buildRepairMutation(
  questions: Question[],
  sel: RepairSelection,
): { toUpdate: Question[]; toDeleteIds: string[] } {
  const plan = analyzeBankRepair(questions);
  const removeSet = new Set(sel.removeFakeQuestions ? plan.removals.map((r) => r.id) : []);
  const toUpdate: Question[] = [];

  for (const q of questions) {
    if (removeSet.has(q.id)) continue;
    let nextStem = q.stem;
    let nextOptions = q.options;
    let changed = false;

    if (sel.fixLeakedStem) {
      const s = cleanLeakedStem(q);
      if (s !== q.stem) {
        nextStem = s;
        changed = true;
      }
    }
    if (sel.fixOptionPrefix) {
      const optRes = cleanOptionPrefixes(q);
      if (optRes.changed) {
        nextOptions = optRes.options;
        changed = true;
      }
    }

    if (changed) {
      toUpdate.push({
        ...q,
        stem: nextStem,
        options: nextOptions,
      });
    }
  }

  return { toUpdate, toDeleteIds: Array.from(removeSet) };
}
