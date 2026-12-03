import type { QuestionType } from '../db/types';

/**
 * 规则引擎切题：把 Markdown / 粘贴的纯文本试卷切分成结构化题目。
 *
 * 支持的写法（宽松识别）：
 *   ## 第一章 / ### 第一节        → 章节路径
 *   1. [单选] 题干……               → 新题（[单选][多选][判断][填空][简答][材料] 可省略，自动推断）
 *   A. 选项 / A、选项 / (A) 选项   → 选项，也支持同一行 "A. x  B. y  C. z"
 *   答案：A / 【答案】AB            → 答案（填空多空用 ；分隔，等价答案用 | 分隔）
 *   解析：…… / 【试题解析】……      → 解析（可多行）；同一行可写多个字段
 *   解析（独占一行）               → 后面各行都归入解析
 *   标签：高频, 2024真题            → 标签
 *   难度：3                        → 难度 1~5
 *   [材料] 后紧跟的 (1)(2)… 小题    → 材料组合题子题
 */

export interface ParsedQuestion {
  /** 原文档中的题号（用于分离式答案配对） */
  num?: number;
  chapterPath: string[];
  type: QuestionType;
  stem: string;
  options: string[];
  /** 解析后的答案：选择题为选项下标（字符串），判断为 'true'/'false'，填空为各空文本 */
  answer: string[];
  analysis: string;
  tags: string[];
  difficulty: number;
  children: ParsedQuestion[];
  /** 源文本中的起始行号（1-based），用于报错定位 */
  line: number;
  warnings: string[];
}

export interface ParseOutput {
  items: ParsedQuestion[];
  warnings: string[];
}

const RE_HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;
const RE_SECTION_HEADER = /^\s*(?:[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十]+[)）]\s*[、.．]?)\s*(.+)$/;
/** 纯大题分组标题（如“判断对错题（每题1分，共10题10分）”），不应被误切为独立简答题 */
const RE_PURE_SECTION_TITLE =
  /^(?:单项选择|多项选择|不定项选择|不定项|单选|多选|判断对错|判断正误|判断|是非|填空|简答|论述|材料分析|案例分析|计算|问答|主观)题?\s*(?:[（(【\[][^）)\]】]{0,50}[）)\]】])?\s*[：:。.]?\s*$/;
const RE_DETACHED_ANSWER_HEADER = /^\s*(?:#{1,6}\s*)?[【\[=—\-*]*\s*(参考答案(?:与解析|及解析)?|答案(?:与解析|及解析|汇总|速查)|标准答案(?:与解析|及解析)?)\s*[】\]=—\-*:：]*\s*$/;
/** 匹配常见题号：1. / 1、 / 1） / 1： / １． / 第1题 / 【1】 / [1] */
const RE_QUESTION = /^\s*(?:第\s*([0-9０-９]{1,4})\s*题\s*[.、．:：)）]?|[【\[]\s*([0-9０-９]{1,4})\s*[】\]]\s*[.、．:：]?|([0-9０-９]{1,4})\s*[.、．)）:：])\s*(?![0-9０-９])(.*)$/;
const RE_SUB = /^\s*[（(]\s*([0-9０-９]{1,3})\s*[)）]\s*(.*)$/;
/** 匹配常见选项：A. / A、 / (A) / A： / a. / (a)，以及“A 中文或数字内容”无标点空格写法（裸空格写法仅限大写，避免误伤英文句首 a） */
const RE_OPTION = /^\s*(?:[（(]?([A-Ha-hＡ-Ｈａ-ｈ])\s*(?:[)）]\s*[.、．:：]?|[.、．:：])\s*|[（(]?([A-HＡ-Ｈ])\s+(?=[\u4e00-\u9fa5\d“"‘'（(]))(.*)$/;
/** 选项切分点：区分大小写并要求前一位不是英文字母或句点，避免切开 USB. / Fig. / e.g. 等英文缩写 */
const RE_OPTION_SPLIT_UPPER = /\s*(?<![A-Za-z.])(?=[（(]?[A-HＡ-Ｈ]\s*(?:[)）]|[.、．:：]))/;
const RE_OPTION_SPLIT_LOWER = /\s*(?<![A-Za-z.])(?=[（(]?[a-hａ-ｈ]\s*(?:[)）]|[.、．:：]))/;
const RE_TYPE_TAG = /^\s*[【\[](单选题?|多选题?|不定项(?:选择题?)?|判断题?|填空题?|简答题?|论述题?|主观题?|问答题?|材料题?|材料|案例分析题?)[】\]]\s*/;

type Field = 'answer' | 'analysis' | 'tags' | 'difficulty';

/**
 * 字段标签别名表。
 * 注意：“解答”按解析处理（简答题里“解答：……”多为解题过程），而“答案：”仍归答案。
 */
const FIELD_LABELS: ReadonlyArray<readonly [string, Field]> = [
  ['正确答案', 'answer'],
  ['参考答案', 'answer'],
  ['标准答案', 'answer'],
  ['答案', 'answer'],
  ['答案解析', 'analysis'],
  ['试题解析', 'analysis'],
  ['题目解析', 'analysis'],
  ['解析', 'analysis'],
  ['分析', 'analysis'],
  ['详解', 'analysis'],
  ['解答', 'analysis'],
  ['知识点', 'tags'],
  ['标签', 'tags'],
  ['难度', 'difficulty'],
];

/** 长标签优先匹配，保证“答案解析”不会被“答案”抢先命中 */
const LABELS_BY_LENGTH: ReadonlyArray<readonly [string, Field]> = [...FIELD_LABELS].sort((a, b) => b[0].length - a[0].length);

/**
 * “解析类标签 + 冒号”，用于切开紧贴答案值的解析（原文没有任何分隔符，
 * 如 “答案：B解析：乙才对。”）。只作用于已确认是答案值的文本，不碰题干与选项正文。
 */
const RE_ANALYSIS_INLINE = new RegExp(
  `(?:${FIELD_LABELS.filter(([, field]) => field === 'analysis')
    .map(([label]) => label)
    .sort((a, b) => b.length - a.length)
    .join('|')})\\s*[:：]`,
);

/** 行中途的冒号形式标签必须紧跟在这些分隔符之后，避免误判题干里的普通词语 */
const RE_FIELD_PREFIX = /[\s。；;，,、)）】\]]/u;

interface FieldMarker {
  field: Field;
  /** 标签起始下标（含括号） */
  start: number;
  /** 标签结束下标（含冒号，不含值） */
  end: number;
}

interface FieldSegment {
  field: Field;
  value: string;
}

function fieldOfLabel(name: string): Field | null {
  for (const [label, field] of FIELD_LABELS) {
    if (label === name) return field;
  }
  return null;
}

/**
 * 在 text 的 from 位置识别一个字段标签，支持三种写法：
 * - 带括号：【答案】/ [解析]（可后接冒号）
 * - 带冒号：答案：/ 解析:
 * - 裸标签：整行只剩“解析”“答案解析”本身（可带【】）
 * 行中途的冒号形式要求前置分隔符，因此“请分析：…”“材料分析：…”不会被切成字段。
 */
function matchFieldAt(text: string, from: number): FieldMarker | null {
  if (from < 0 || from >= text.length) return null;
  const ch = text[from];
  if (ch === '【' || ch === '[') {
    const closeCh = ch === '【' ? '】' : ']';
    const closeIdx = text.indexOf(closeCh, from + 1);
    if (closeIdx <= from) return null;
    const field = fieldOfLabel(text.slice(from + 1, closeIdx).trim());
    if (!field) return null;
    let end = closeIdx + 1;
    if (text[end] === '：' || text[end] === ':') end++;
    return { field, start: from, end };
  }
  // 行中途：必须是分隔符之后才开始，防止把词中的“分析”当作字段
  if (from > 0 && !RE_FIELD_PREFIX.test(text[from - 1])) return null;
  for (const [label, field] of LABELS_BY_LENGTH) {
    if (!text.startsWith(label, from)) continue;
    const end = from + label.length;
    if (text[end] === '：' || text[end] === ':') return { field, start: from, end: end + 1 };
    // 裸标签只在“整行只剩标签”时生效
    if (text.slice(end).trim() === '') return { field, start: from, end };
    return null;
  }
  return null;
}

/** 从 from 开始向后寻找第一个字段标签 */
function findNextFieldMarker(text: string, from: number): FieldMarker | null {
  for (let i = Math.max(0, from); i < text.length; i++) {
    const m = matchFieldAt(text, i);
    if (m) return m;
  }
  return null;
}

/** 归一化字段值：解析值去掉前置句号/分号；非末段再切掉分隔符残留 */
function normalizeFieldValue(raw: string, field: Field, hasNext: boolean): string {
  let v = raw.trim();
  if (field === 'analysis') v = v.replace(/^[。；;，,、:：\s]+/u, '');
  if (hasNext) v = v.replace(/[。；;，,、:：\s]+$/u, '');
  return v.trim();
}

/** 从 first 标记起，把一行切成若干 { field, value } 段（支持同一行多个字段） */
function splitFromMarker(line: string, first: FieldMarker): FieldSegment[] {
  const segments: FieldSegment[] = [];
  let marker: FieldMarker | null = first;
  while (marker) {
    const next = findNextFieldMarker(line, marker.end);
    const raw = line.slice(marker.end, next ? next.start : line.length);
    const hasNext = next !== null;
    // 答案值里紧贴“解析：”（前面没有任何分隔符）时在此处切开；
    // 切出的解析正文不再二次切分，因此 “应选乙。分析过程见教材” 保持完整
    if (marker.field === 'answer') {
      const inline = raw.match(RE_ANALYSIS_INLINE);
      const cut = inline ? (inline.index ?? -1) : -1;
      if (inline && cut >= 0) {
        segments.push({ field: 'answer', value: normalizeFieldValue(raw.slice(0, cut), 'answer', true) });
        segments.push({
          field: 'analysis',
          value: normalizeFieldValue(raw.slice(cut + inline[0].length), 'analysis', hasNext),
        });
        marker = next;
        continue;
      }
    }
    segments.push({ field: marker.field, value: normalizeFieldValue(raw, marker.field, hasNext) });
    marker = next;
  }
  return segments;
}

/**
 * 行首（忽略缩进）字段切段。
 * requireAnswerLead = true 时只接受“答案”类标签或【】括号标签，
 * 避免把 “1. 分析：下列数据” 这类以常见词开头的题干吞成解析字段。
 */
function splitLeadingFields(line: string, requireAnswerLead = false): FieldSegment[] | null {
  const text = line.replace(/^\s+/, '');
  const first = matchFieldAt(text, 0);
  if (!first) return null;
  if (requireAnswerLead) {
    const bracketed = text[0] === '【' || text[0] === '[';
    if (first.field !== 'answer' && !bracketed) return null;
  }
  return splitFromMarker(text, first);
}

/** 把一段字段值写入草稿 */
function writeField(d: Draft, seg: FieldSegment): void {
  switch (seg.field) {
    case 'answer':
      d.answerRaw.push(seg.value);
      break;
    case 'analysis':
      d.analysis.push(seg.value);
      break;
    case 'tags':
      d.tagsRaw += ' ' + seg.value;
      break;
    default:
      d.difficultyRaw = seg.value;
      break;
  }
}

function typeFromTag(tag: string): QuestionType {
  if (tag.startsWith('单选')) return 'single';
  if (tag.startsWith('多选') || tag.startsWith('不定项')) return 'multiple';
  if (tag.startsWith('判断')) return 'judge';
  if (tag.startsWith('填空')) return 'fill';
  if (tag.startsWith('材料') || tag.startsWith('案例')) return 'material';
  return 'subjective';
}

const FULLWIDTH_LETTER = (c: string) =>
  c.replace(/[Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).toUpperCase();

const TO_ASCII_DIGITS = (s: string) =>
  s.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));

const IS_LOWER_ASCII_OR_FW = (c: string) => /[a-hａ-ｈ]/.test(c);

const JUDGE_TRUE = /^(对|正确|√|✓|✔|t|true|是|yes|y)$/i;
const JUDGE_FALSE = /^(错|错误|×|✗|✘|x|f|false|否|no|n)$/i;

interface Draft {
  num?: number;
  chapterPath: string[];
  explicitType: QuestionType | null;
  sectionHintType: QuestionType | null;
  stem: string[];
  options: string[];
  answerRaw: string[];
  analysis: string[];
  tagsRaw: string;
  difficultyRaw: string;
  line: number;
  children: Draft[];
  isSub: boolean;
}

function newDraft(chapterPath: string[], line: number, isSub: boolean, num?: number, sectionHintType: QuestionType | null = null): Draft {
  return {
    num,
    chapterPath: [...chapterPath],
    explicitType: null,
    sectionHintType,
    stem: [],
    options: [],
    answerRaw: [],
    analysis: [],
    tagsRaw: '',
    difficultyRaw: '',
    line,
    children: [],
    isSub,
  };
}

/** 题干中“____”或“（ ）”形式的空数量 */
export function countBlanks(stem: string): number {
  const underscores = stem.match(/_{2,}|＿{2,}/g)?.length ?? 0;
  return underscores;
}

/** 判断题题干末尾若残留答案（“。错”“ 对”“√”），剥离之；题干过短时保留原样 */
function stripJudgeAnswerSuffix(stem: string): string {
  const m = stem.match(/\s*(对|错|√|×|✓|✗)\s*$/);
  if (!m || m.index === undefined) return stem;
  const head = stem.slice(0, m.index).trimEnd();
  return head.length >= 4 ? head : stem;
}

/**
 * 从答案文本中提取选项字母（A-H），防止英文词或解释性文字串入答案：
 * 例如 “B（因为AlphaFold2的DNA）”、“选B，不是C”、“A，GDP增长” 都只提取正确选项字母。
 */
function parseChoiceLetters(raw: string): string[] {
  const norm = FULLWIDTH_LETTER(raw).trim();
  if (!norm) return [];
  const cleaned = norm
    .replace(/^(?:正确|标准|参考)?(?:答案|选项)?\s*(?:为|是|:|：)?\s*/, '')
    .replace(/^(?:本题)?(?:应选|选(?:择|项)?)\s*(?:为|是)?\s*/, '')
    .replace(/^[（(\[【\s]+/, '');
  const lead = cleaned.match(/^([A-H]+(?:[\s,，、/和与及&+]+[A-H]+)*)(?=\s*$|[^A-Za-z])/);
  if (lead) {
    const letters = lead[1].replace(/[^A-H]/g, '');
    return Array.from(new Set(letters.split(''))).sort();
  }
  // 兜底：从整句中仅提取独立选项字母串（两侧均不能紧贴英文字母，避免提取 AlphaFold / DNA / GDP 中的字母）
  const standalone = Array.from(norm.matchAll(/(?<![A-Za-z])[A-H]+(?![A-Za-z])/g))
    .map((m) => m[0])
    .join('');
  return standalone ? Array.from(new Set(standalone.split(''))).sort() : [];
}

const RE_START_CHOICE_PAREN = /^[（(\[【]\s*([A-Ha-hＡ-Ｈａ-ｈ](?:[\s,，、]*[A-Ha-hＡ-Ｈａ-ｈ])*)\s*[)）\]】]\s*/;
const RE_END_CHOICE_PAREN = /[（(\[【]\s*([A-Ha-hＡ-Ｈａ-ｈ](?:[\s,，、]*[A-Ha-hＡ-Ｈａ-ｈ])*)\s*[)）\]】](\s*[。？?！!：:．.]?\s*)$/;
const RE_END_CHOICE_AFTER_EMPTY_PAREN = /([（(]\s*[)）])\s*([A-Ha-hＡ-Ｈａ-ｈ](?:[\s,，、]*[A-Ha-hＡ-Ｈａ-ｈ])*)(\s*[。？?！!：:．.]?\s*)$/;
const RE_ANY_CHOICE_PAREN = /[（(\[【]\s*([A-Ha-hＡ-Ｈａ-ｈ](?:[\s,，、]*[A-Ha-hＡ-Ｈａ-ｈ])*)\s*[)）\]】]/g;
const RE_CHOICE_PAREN_FALSE_PREFIX = /(?:图|表|式|第|选项|维生素|附录|方案)\s*$/;
const RE_START_JUDGE_PAREN = /^[（(\[【]\s*(对|错|正确|错误|√|×|✓|✗|✔|✘|T|F|t|f|是|否)\s*[)）\]】]\s*/;
const RE_END_JUDGE_PAREN = /[（(\[【]\s*(对|错|正确|错误|√|×|✓|✗|✔|✘|T|F|t|f|是|否)\s*[)）\]】](\s*[。？?！!．.]?\s*)$/;

/**
 * 识别并遮盖题干括号里自带的答案（如 “……说明（B）”、“……说明（b）”、“……说明[B]”、“……说明（）B”、“（B）……”、“……的是（ABC）。”）：
 * - 选择题：仅当括号内字母全部落在当前选项范围内才提取，并替换为 “（　）” 或剥离句首泄题括号；
 * - 若同时存在独立的“答案：B”行，仍会遮盖题干里残留的答案。
 */
function extractInlineChoiceAnswer(stem: string, optionCount: number, explicitAnswerText: string): { stem: string; letters: string[] } {
  const isValid = (letters: string[]) => letters.length > 0 && letters.every((l) => l.charCodeAt(0) - 65 < optionCount);
  const explicitLetters = parseChoiceLetters(explicitAnswerText);

  // 1) 优先匹配题干末尾括号（含圆括号/方括号/大小写/全角：“……说明（B）”、“……说明[b]”）
  const endMatch = stem.match(RE_END_CHOICE_PAREN);
  if (endMatch && endMatch.index !== undefined) {
    const letters = parseChoiceLetters(endMatch[1]);
    const prefix = stem.slice(0, endMatch.index);
    if (isValid(letters) && !RE_CHOICE_PAREN_FALSE_PREFIX.test(prefix)) {
      const masked = `${prefix}（　）${endMatch[2] ?? ''}`;
      return { stem: masked, letters };
    }
  }

  // 2) 匹配空括号外紧跟答案字母（如 “……说明（）B”、“……说明( ) AC。”）
  const afterEmpty = stem.match(RE_END_CHOICE_AFTER_EMPTY_PAREN);
  if (afterEmpty && afterEmpty.index !== undefined) {
    const letters = parseChoiceLetters(afterEmpty[2]);
    if (isValid(letters)) {
      const prefix = stem.slice(0, afterEmpty.index);
      return { stem: `${prefix}（　）${afterEmpty[3] ?? ''}`, letters };
    }
  }

  // 3) 匹配题干句首括号答案（复习资料常见：“（B）下列关于……的说法正确的是”）
  const startMatch = stem.match(RE_START_CHOICE_PAREN);
  if (startMatch) {
    const letters = parseChoiceLetters(startMatch[1]);
    const rest = stem.slice(startMatch[0].length);
    if (isValid(letters) && rest.length >= 4) {
      return { stem: rest, letters };
    }
  }

  // 4) 其次匹配题干中段括号（如 “在（ B ）中……”），要求无歧义或与显式答案完全一致
  const matches = Array.from(stem.matchAll(RE_ANY_CHOICE_PAREN)).filter((m) => {
    const idx = m.index ?? 0;
    const prefix = stem.slice(0, idx);
    return isValid(parseChoiceLetters(m[1])) && !RE_CHOICE_PAREN_FALSE_PREFIX.test(prefix);
  });
  if (matches.length > 0) {
    const target =
      explicitLetters.length > 0
        ? matches.find((m) => parseChoiceLetters(m[1]).join('') === explicitLetters.join(''))
        : matches.length === 1
          ? matches[0]
          : undefined;
    if (target && target.index !== undefined) {
      const letters = parseChoiceLetters(target[1]);
      const masked = `${stem.slice(0, target.index)}（　）${stem.slice(target.index + target[0].length)}`;
      return { stem: masked, letters };
    }
  }

  return { stem, letters: [] };
}

function extractInlineJudgeAnswer(stem: string): { stem: string; answer: 'true' | 'false' | null } {
  const m = stem.match(RE_END_JUDGE_PAREN);
  if (m && m.index !== undefined) {
    const val = m[1];
    const answer = JUDGE_TRUE.test(val) ? 'true' : JUDGE_FALSE.test(val) ? 'false' : null;
    if (answer) return { stem: `${stem.slice(0, m.index)}（　）${m[2] ?? ''}`, answer };
  }
  const sm = stem.match(RE_START_JUDGE_PAREN);
  if (sm) {
    const val = sm[1];
    const answer = JUDGE_TRUE.test(val) ? 'true' : JUDGE_FALSE.test(val) ? 'false' : null;
    const rest = stem.slice(sm[0].length);
    if (answer && rest.length >= 4) return { stem: rest, answer };
  }
  return { stem, answer: null };
}

function finalize(d: Draft): ParsedQuestion {
  const warnings: string[] = [];
  let stem = d.stem.join('\n').trim();
  const answerText = d.answerRaw.join('\n').trim();
  const options = d.options.map((o) => o.trim());
  let type: QuestionType;
  let answer: string[] = [];

  // 预先探测题干括号内嵌答案（供类型推断与遮盖泄题共用）
  let inlineChoiceLetters: string[] = [];
  let inlineJudge: 'true' | 'false' | null = null;
  if (options.length >= 2) {
    const res = extractInlineChoiceAnswer(stem, options.length, answerText);
    stem = res.stem;
    inlineChoiceLetters = res.letters;
  } else if (d.children.length === 0) {
    const res = extractInlineJudgeAnswer(stem);
    if (res.answer) {
      stem = res.stem;
      inlineJudge = res.answer;
    }
  }

  const effectiveChoiceLetters = parseChoiceLetters(answerText).length > 0 ? parseChoiceLetters(answerText) : inlineChoiceLetters;

  if (d.explicitType) {
    type = d.explicitType;
  } else if (d.children.length > 0) {
    type = 'material';
  } else if (options.length >= 2) {
    if (d.sectionHintType === 'multiple' || effectiveChoiceLetters.length > 1) type = 'multiple';
    else type = 'single';
  } else if (JUDGE_TRUE.test(answerText) || JUDGE_FALSE.test(answerText) || inlineJudge !== null) {
    type = 'judge';
  } else if (d.sectionHintType === 'judge') {
    type = 'judge';
  } else if (countBlanks(stem) > 0 || d.sectionHintType === 'fill') {
    type = 'fill';
  } else if (d.sectionHintType === 'subjective') {
    type = 'subjective';
  } else {
    type = 'subjective';
  }

  switch (type) {
    case 'single':
    case 'multiple': {
      const letters = effectiveChoiceLetters;
      answer = letters.map((l) => String(l.charCodeAt(0) - 65)).filter((i) => Number(i) < options.length);
      if (options.length < 2) warnings.push('选择题选项少于 2 个');
      if (answer.length === 0) warnings.push('未识别到答案');
      if (type === 'single' && answer.length > 1) type = 'multiple';
      break;
    }
    case 'judge':
      if (JUDGE_TRUE.test(answerText)) answer = ['true'];
      else if (JUDGE_FALSE.test(answerText)) answer = ['false'];
      else if (inlineJudge) answer = [inlineJudge];
      else warnings.push('判断题答案无法识别（应为 对/错、√/×）');
      // 原稿常把答案直接写在题干末尾（“…直线上升的。错”），导入时剥离，避免混入题干
      stem = stripJudgeAnswerSuffix(stem);
      break;
    case 'fill': {
      answer = answerText
        .split(/[；;\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const blanks = countBlanks(stem) || (stem.match(/[（(]\s*[)）]/g)?.length ?? 0);
      if (answer.length === 0) warnings.push('未识别到填空答案');
      else if (blanks > 0 && blanks !== answer.length)
        warnings.push(`题干有 ${blanks} 个空，但答案有 ${answer.length} 项`);
      break;
    }
    case 'subjective':
      answer = answerText ? [answerText] : [];
      break;
    case 'material':
      answer = [];
      break;
  }

  if (!stem) warnings.push('题干为空');
  const difficulty = Math.min(5, Math.max(1, parseInt(d.difficultyRaw, 10) || 3));
  const tags = d.tagsRaw
    .split(/[,，、;；\s]+/)
    .map((t) => t.replace(/^#/, '').trim())
    .filter(Boolean);

  return {
    num: d.num,
    chapterPath: d.chapterPath,
    type,
    stem,
    options: type === 'single' || type === 'multiple' ? options : [],
    answer,
    analysis: d.analysis.join('\n').trim(),
    tags,
    difficulty,
    children: d.children.map(finalize),
    line: d.line,
    warnings,
  };
}

function hintTypeFromSection(title: string): QuestionType | null {
  if (/单选|单项选择/.test(title)) return 'single';
  if (/多选|多项选择|不定项/.test(title)) return 'multiple';
  if (/判断|是非/.test(title)) return 'judge';
  if (/填空/.test(title)) return 'fill';
  if (/简答|论述|问答|主观|计算|证明|作文/.test(title)) return 'subjective';
  if (/材料|案例|阅读理解/.test(title)) return 'material';
  return null;
}

export interface DetachedAnswerEntry {
  answer: string;
  analysis: string;
}

/**
 * 解析独立答案区文本（常见于 Word/PDF 试卷末尾的“参考答案”）：
 * - 区间写法：1-5 ABCDA  6-10 BCDAB
 * - 单行多题：1.A 2.BC 3.对 4.D
 * - 逐题含解析：1. B  解析：……  /  1.【答案】AC\n【解析】……
 */
export function parseDetachedAnswers(text: string): Map<number, DetachedAnswerEntry> {
  const map = new Map<number, DetachedAnswerEntry>();
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let curNum: number | null = null;
  let inAnalysis = false;

  const setEntry = (num: number, answer: string, analysis = '') => {
    const prev = map.get(num);
    map.set(num, {
      answer: answer.trim() || prev?.answer || '',
      analysis: [prev?.analysis, analysis.trim()].filter(Boolean).join('\n'),
    });
  };

  /** 写入一行“答案 / 解析”，支持 1.【答案】B【解析】… 这类同行多字段写法 */
  const applyDetachedLine = (num: number, rest: string) => {
    const first = findNextFieldMarker(rest, 0);
    if (!first) {
      const text = rest.trim();
      // 答案值后紧贴解析且无分隔符：“1. B解析：说明”
      const inline = text.match(RE_ANALYSIS_INLINE);
      const cut = inline ? (inline.index ?? -1) : -1;
      if (inline && cut > 0) {
        setEntry(num, text.slice(0, cut));
        setEntry(num, '', normalizeFieldValue(text.slice(cut + inline[0].length), 'analysis', false));
        inAnalysis = true;
        return;
      }
      setEntry(num, text);
      return;
    }
    const head = rest.slice(0, first.start).trim();
    if (head) setEntry(num, head);
    for (const seg of splitFromMarker(rest, first)) {
      if (seg.field === 'analysis') {
        setEntry(num, '', seg.value);
        inAnalysis = true;
      } else if (seg.field === 'answer') {
        setEntry(num, seg.value);
        inAnalysis = false;
      }
    }
  };

  for (const raw of lines) {
    const line = TO_ASCII_DIGITS(raw).trim();
    if (!line) continue;
    // 跳过“一、单选题”之类的分节标题
    if (RE_SECTION_HEADER.test(line) || RE_HEADING.test(line) || RE_DETACHED_ANSWER_HEADER.test(line)) {
      curNum = null;
      inAnalysis = false;
      continue;
    }

    // 1) 区间格式：1-5 ABCDA  6-10 b d c a b（兼容全角连字符 －）
    const rangeMatches = Array.from(line.matchAll(/(\d{1,4})\s*[-－~～—–]\s*(\d{1,4})\s*[:：.、]?\s*([A-Ha-hＡ-Ｈａ-ｈ√×对错TFtf\s]+)/g));
    if (rangeMatches.length > 0 && line.replace(/(\d{1,4})\s*[-－~～—–]\s*(\d{1,4})\s*[:：.、]?\s*[A-Ha-hＡ-Ｈａ-ｈ√×对错TFtf\s]+/g, '').trim() === '') {
      for (const m of rangeMatches) {
        const start = parseInt(m[1], 10);
        const end = parseInt(m[2], 10);
        const tokens = FULLWIDTH_LETTER(m[3]).replace(/\s+/g, '').split('');
        if (end >= start && tokens.length === end - start + 1) {
          tokens.forEach((tok, idx) => setEntry(start + idx, tok));
        }
      }
      curNum = null;
      inAnalysis = false;
      continue;
    }

    // 2) 同行多个简洁答案：1.A 2.bc 3.对 4.D
    const multiInline = Array.from(line.matchAll(/(?:^|\s)(\d{1,4})\s*[.、．)）:：]\s*([A-Ha-hＡ-Ｈａ-ｈ]{1,8}|对|错|正确|错误|√|×)(?=\s|$)/g));
    if (multiInline.length >= 2) {
      for (const m of multiInline) setEntry(parseInt(m[1], 10), m[2]);
      curNum = null;
      inAnalysis = false;
      continue;
    }

    // 3) “题号 答案”空格分隔：1 B / 2 对 / 3 ac
    const spaceForm = line.match(/^(\d{1,4})\s+([A-Ha-hＡ-Ｈａ-ｈ]{1,8}|对|错|正确|错误|√|×)$/);
    if (spaceForm) {
      curNum = parseInt(spaceForm[1], 10);
      inAnalysis = false;
      setEntry(curNum, spaceForm[2]);
      continue;
    }

    // 4) 逐题带答案与解析：1. B 解析：… / 1.【答案】B【解析】… / 第1题 B / 【1】B / (1) B
    const qm = line.match(/^(?:第\s*(\d{1,4})\s*题\s*[.、．:：)）]?|[【\[（(]\s*(\d{1,4})\s*[】\])）]\s*[.、．:：]?|(\d{1,4})\s*[.、．)）:：])\s*(.*)$/);
    if (qm) {
      curNum = parseInt(qm[1] ?? qm[2] ?? qm[3], 10);
      inAnalysis = false;
      applyDetachedLine(curNum, qm[4]);
      continue;
    }

    if (curNum !== null) {
      const segs = splitLeadingFields(line);
      if (segs) {
        for (const seg of segs) {
          if (seg.field === 'analysis') {
            setEntry(curNum, '', seg.value);
            inAnalysis = true;
          } else if (seg.field === 'answer') {
            setEntry(curNum, seg.value);
            inAnalysis = false;
          }
        }
        continue;
      }
      if (inAnalysis) setEntry(curNum, '', line);
      else setEntry(curNum, (map.get(curNum)?.answer ? map.get(curNum)!.answer + '\n' : '') + line);
    }
  }
  return map;
}

/** 将独立答案区配对回填到已切分的题目列表 */
export function applyDetachedAnswers(items: ParsedQuestion[], answerText: string): { items: ParsedQuestion[]; matched: number; warnings: string[] } {
  const ansMap = parseDetachedAnswers(answerText);
  if (ansMap.size === 0) {
    const warnings: string[] = [];
    const walk = (list: ParsedQuestion[]) =>
      list.forEach((it) => {
        it.warnings.forEach((w) => warnings.push(`第 ${it.line} 行：${w}`));
        walk(it.children);
      });
    walk(items);
    return { items, matched: 0, warnings };
  }

  let matched = 0;
  let seq = 0;
  const applyOne = (q: ParsedQuestion): ParsedQuestion => {
    if (q.children.length > 0) {
      return { ...q, children: q.children.map(applyOne) };
    }
    seq++;
    const entry = (q.num !== undefined ? ansMap.get(q.num) : undefined) ?? ansMap.get(seq);
    if (!entry || (q.answer.length > 0 && q.analysis)) return q;

    const d = newDraft(q.chapterPath, q.line, false, q.num, q.type === 'multiple' ? 'multiple' : null);
    // 保留显式类型，除非原本因缺答案被误判成 single/subjective
    d.explicitType = q.options.length >= 2 ? null : q.type === 'subjective' && (JUDGE_TRUE.test(entry.answer) || JUDGE_FALSE.test(entry.answer)) ? 'judge' : q.type;
    d.stem = [q.stem];
    d.options = q.options;
    d.answerRaw = q.answer.length > 0 ? [] : [entry.answer];
    d.analysis = [q.analysis || entry.analysis].filter(Boolean);
    d.tagsRaw = q.tags.join(',');
    d.difficultyRaw = String(q.difficulty);

    if (q.answer.length > 0) {
      // 仅补解析
      if (!q.analysis && entry.analysis) {
        matched++;
        return { ...q, analysis: entry.analysis };
      }
      return q;
    }
    matched++;
    return finalize(d);
  };

  const next = items.map(applyOne);
  const warnings: string[] = [];
  const walk = (list: ParsedQuestion[]) =>
    list.forEach((it) => {
      it.warnings.forEach((w) => warnings.push(`第 ${it.line} 行：${w}`));
      walk(it.children);
    });
  walk(next);
  return { items: next, matched, warnings };
}

export function parseQuestionText(text: string): ParseOutput {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const items: ParsedQuestion[] = [];
  const headingStack: string[] = [];
  let top: Draft | null = null; // 当前顶层题
  let cur: Draft | null = null; // 当前正在写入的题（可能是子题）
  let section: 'stem' | 'option' | Field = 'stem';
  let sectionHintType: QuestionType | null = null;
  let inCode = false;
  let detachedStart = -1;

  const flushTop = () => {
    if (top) items.push(finalize(top));
    top = null;
    cur = null;
  };

  const startQuestion = (rest: string, lineNo: number, isSub: boolean, num?: number) => {
    const d = newDraft(headingStack, lineNo, isSub, num, isSub ? null : sectionHintType);
    const m = rest.match(RE_TYPE_TAG);
    if (m) {
      d.explicitType = typeFromTag(m[1]);
      rest = rest.slice(m[0].length);
    }
    // 题号后直接跟字段标签（如 “1.【答案】B【解析】…”）时按字段写入，不污染题干；
    // 仅答案类标签或【】括号标签才接受，防止“1. 分析：…”把题干吞成解析
    const segments = splitLeadingFields(rest, true);
    if (segments) {
      for (const seg of segments) writeField(d, seg);
      section = segments[segments.length - 1].field;
    } else {
      const inlineAns = findNextFieldMarker(rest, 1);
      if (inlineAns && inlineAns.field === 'answer') {
        const head = rest.slice(0, inlineAns.start).trim();
        if (head) d.stem.push(head);
        for (const seg of splitFromMarker(rest, inlineAns)) writeField(d, seg);
        section = 'stem';
      } else {
        if (rest.trim()) d.stem.push(rest);
        section = 'stem';
      }
    }
    return d;
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const line = lines[idx];

    // 代码块内原样保留
    if (/^\s*```/.test(line)) inCode = !inCode;
    if (inCode || /^\s*```/.test(line)) {
      if (cur) appendLine(cur, section, line);
      continue;
    }

    // 已经切出题目后遇到独立的“参考答案 / 答案与解析”分隔行 → 剩余内容作为分离式答案区
    if ((items.length > 0 || top !== null) && RE_DETACHED_ANSWER_HEADER.test(line)) {
      detachedStart = idx + 1;
      break;
    }

    const h = line.match(RE_HEADING);
    if (h) {
      flushTop();
      const level = h[1].length;
      headingStack.length = Math.max(0, level - 1);
      // 用 # 层级构造路径，跳级时补齐
      while (headingStack.length < level - 1) headingStack.push('未命名');
      const title = h[2].trim();
      headingStack.push(title);
      const hint = hintTypeFromSection(title);
      if (hint) sectionHintType = hint;
      // 一级标题当作题库名不计入章节路径：统一保留，由导入方决定
      continue;
    }

    // Word / PDF 常见的“一、单项选择题”“（三）判断对错题（每题1分）”大题标题
    const sec = line.match(RE_SECTION_HEADER);
    if (sec) {
      const hint = hintTypeFromSection(sec[1]);
      if (hint) {
        flushTop();
        sectionHintType = hint;
        continue;
      }
    }
    // 无序号的纯大题标题（如“判断对错题（每题1分，共10题10分）”）同样只切换题型提示，不生成假题
    if (RE_PURE_SECTION_TITLE.test(line.trim())) {
      const hint = hintTypeFromSection(line.trim());
      if (hint) {
        flushTop();
        sectionHintType = hint;
        continue;
      }
    }

    const sub = line.match(RE_SUB);
    const topIsMaterial = top !== null && ((top as Draft).explicitType === 'material' || (top as Draft).children.length > 0);
    if (sub && top && topIsMaterial) {
      const child = startQuestion(sub[2], lineNo, true, parseInt(TO_ASCII_DIGITS(sub[1]), 10));
      (top as Draft).children.push(child);
      cur = child;
      continue;
    }

    const q = line.match(RE_QUESTION);
    if (q) {
      const qRest = q[4].trim();
      // 阿拉伯数字编号的大题标题（如“3. 判断对错题（每题1分，共10题10分）”）不切为简答题
      if (RE_PURE_SECTION_TITLE.test(qRest)) {
        const hint = hintTypeFromSection(qRest);
        if (hint) {
          flushTop();
          sectionHintType = hint;
          continue;
        }
      }
      flushTop();
      const qNum = parseInt(TO_ASCII_DIGITS(q[1] ?? q[2] ?? q[3]), 10);
      top = startQuestion(q[4], lineNo, false, qNum);
      cur = top;
      continue;
    }

    if (!cur) {
      // 题目之外的散文本：若出现类型标签也视为新题开始
      const t = line.match(RE_TYPE_TAG);
      if (t) {
        top = startQuestion(line, lineNo, false);
        cur = top;
      }
      continue;
    }

    // 字段行：行首为 答案 / 解析 / 标签 / 难度 等标签，允许同一行写多个字段
    const segments = splitLeadingFields(line);
    if (segments) {
      for (const seg of segments) {
        section = seg.field;
        writeField(cur, seg);
      }
      continue;
    }

    const o = line.match(RE_OPTION);
    if (o && (section === 'stem' || section === 'option')) {
      const leadRawLetter = o[1] ?? o[2];
      const leadIsLower = IS_LOWER_ASCII_OR_FW(leadRawLetter);
      // 题干行末尾若粘了首个选项（“…（）    A. 自由是绝对的”），在遇到 B 选项时回切出来，
      // 否则整段会并入题干、后续选项整体前移一位
      if (section === 'stem' && (cur as Draft).options.length === 0 && FULLWIDTH_LETTER(leadRawLetter) === 'B') {
        const st = cur as Draft;
        const lastIdx = st.stem.length - 1;
        const last = lastIdx >= 0 ? st.stem[lastIdx] : '';
        const tail = last.match(/^(.*\S)(?:\s+|(?<=[)）？?。！!\]】]))[AＡaａ]\s*[.、．:：]\s*(\S.*)$/);
        if (tail) {
          st.stem[lastIdx] = tail[1].trimEnd();
          st.options.push(tail[2].trim());
        }
      }
      // 行首为选项字母时允许行中途切字段，但必须先命中“答案”类标签：
      // 只有“分析：/解析：”而没先出现答案标签的选项行，一律按选项正文处理
      // （例： “C. 分析：下列数据” 不能把选项 C 截断成解析字段）
      const candidate = findNextFieldMarker(line, 1);
      const fieldMark = candidate && candidate.field === 'answer' ? candidate : null;
      const splitRe = leadIsLower ? RE_OPTION_SPLIT_LOWER : RE_OPTION_SPLIT_UPPER;
      const parts = (fieldMark ? line.slice(0, fieldMark.start) : line)
        .trim()
        .split(splitRe)
        .filter((p) => p.trim() !== '');
      // 只接收字母严格递增且大小写与行首一致的段落，避免把选项正文里的“e.g.”/“B.”误切为新选项
      let lastLetter = -1;
      for (const part of parts) {
        const pm = part.match(RE_OPTION);
        const rawLetter = pm ? (pm[1] ?? pm[2]) : '';
        const letter = pm ? FULLWIDTH_LETTER(rawLetter).charCodeAt(0) - 65 : -1;
        const caseMatch = pm ? IS_LOWER_ASCII_OR_FW(rawLetter) === leadIsLower : false;
        const stepValid = leadIsLower ? (lastLetter === -1 || letter === lastLetter + 1) : letter > lastLetter;
        if (pm && caseMatch && stepValid) {
          (cur as Draft).options.push(pm[3].trim());
          lastLetter = letter;
        } else if ((cur as Draft).options.length) {
          const opts = (cur as Draft).options;
          opts[opts.length - 1] += ' ' + part.trim();
        }
      }
      section = 'option';
      if (fieldMark) {
        for (const seg of splitFromMarker(line, fieldMark)) {
          section = seg.field;
          writeField(cur, seg);
        }
      }
      continue;
    }

    // 题干续行末尾若带内联“答案：X”，同样切分写入
    if (section === 'stem') {
      const inlineAns = findNextFieldMarker(line, 1);
      if (inlineAns && inlineAns.field === 'answer') {
        const head = line.slice(0, inlineAns.start).trim();
        if (head) cur.stem.push(head);
        for (const seg of splitFromMarker(line, inlineAns)) writeField(cur, seg);
        continue;
      }
    }

    appendLine(cur, section, line);
  }

  flushTop();

  if (detachedStart >= 0) {
    const res = applyDetachedAnswers(items, lines.slice(detachedStart).join('\n'));
    return { items: res.items, warnings: res.warnings };
  }

  const warnings: string[] = [];
  const walk = (list: ParsedQuestion[]) =>
    list.forEach((it) => {
      it.warnings.forEach((w) => warnings.push(`第 ${it.line} 行：${w}`));
      walk(it.children);
    });
  walk(items);
  return { items, warnings };
}

const TYPE_ALIASES: Record<string, QuestionType> = {
  single: 'single',
  multiple: 'multiple',
  judge: 'judge',
  fill: 'fill',
  subjective: 'subjective',
  material: 'material',
};

/** 从表格 / JSON 字段构造题目（复用同一套推断与校验逻辑） */
export function parsedFromFields(f: {
  type?: string;
  stem: string;
  options: string[];
  answer: string;
  analysis?: string;
  tags?: string;
  difficulty?: string | number;
  chapterPath?: string[];
  line?: number;
}): ParsedQuestion {
  const d = newDraft(f.chapterPath ?? [], f.line ?? 0, false);
  const t = (f.type ?? '').trim();
  if (t) d.explicitType = TYPE_ALIASES[t.toLowerCase()] ?? typeFromTag(t);
  d.stem = [f.stem ?? ''];
  d.options = f.options.map((o) => String(o ?? '').trim()).filter((o) => o.length > 0);
  d.answerRaw = [String(f.answer ?? '')];
  d.analysis = [f.analysis ?? ''];
  d.tagsRaw = f.tags ?? '';
  d.difficultyRaw = String(f.difficulty ?? '');
  return finalize(d);
}

function appendLine(d: Draft, section: 'stem' | 'option' | Field, line: string) {
  switch (section) {
    case 'stem':
      d.stem.push(line);
      break;
    case 'option':
      if (line.trim() && d.options.length) d.options[d.options.length - 1] += '\n' + line;
      break;
    case 'answer':
      if (line.trim()) d.answerRaw.push(line);
      break;
    case 'analysis':
      d.analysis.push(line);
      break;
    case 'tags':
      d.tagsRaw += ' ' + line;
      break;
    default:
      break;
  }
}
