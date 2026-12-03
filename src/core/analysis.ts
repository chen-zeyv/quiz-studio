import type { Question, QuestionStat } from '../db/types';

/**
 * 解析文本 → 结构化分块。
 *
 * 面试题的解析里常混有「考点 / 口诀 / 易错点 / 举一反三」这几类内容。
 * 本模块把这类标记切出来，供答题页分块渲染；没有标记时原样作为正文返回。
 *
 * 支持的标记：
 * - 方括号（可出现在行首或行内）：【考点】【口诀】【记忆口诀】【易错点】【易错】【举一反三】
 * - 冒号（仅行首，可带缩进）：考点：/ 考点: / 口诀：/ 易错点：/ 举一反三：
 *
 * 设计约束：
 * - 方括号标记必须完整匹配 `【口诀】`，避免把普通括号里的半角 "[口诀]" 误判；
 * - 冒号形式只在行首生效，避免正文里“…其中考点：主语”被切断；
 * - 代码块（``` / ~~~）内的标记不识别，保证代码块内容不被切碎。
 */

export type AnalysisSectionKind = 'term' | 'mnemonic' | 'pitfall' | 'extend';

export interface AnalysisSection {
  kind: AnalysisSectionKind;
  /** 展示标题（同一类型的别名统一成一个标题） */
  title: string;
  /** 分块内容，保留 Markdown、换行与公式 */
  text: string;
}

export interface ParsedAnalysis {
  /** 标记之前的正文；无标记时为全文 */
  body: string;
  /** 按首次出现顺序排列（同类型已合并） */
  sections: AnalysisSection[];
}

/** 各类型的展示标题 */
export const SECTION_TITLE: Record<AnalysisSectionKind, string> = {
  term: '考点',
  mnemonic: '记忆口诀',
  pitfall: '易错点',
  extend: '举一反三',
};

/** 卡片渲染顺序：考点 → 记忆口诀 → 易错点 → 举一反三 */
export const SECTION_ORDER: AnalysisSectionKind[] = ['term', 'mnemonic', 'pitfall', 'extend'];

/** 方括号标记：可出现在行内任意位置 */
const BRACKET_MARKERS: { token: string; kind: AnalysisSectionKind }[] = [
  { token: '【考点】', kind: 'term' },
  { token: '【记忆口诀】', kind: 'mnemonic' },
  { token: '【口诀】', kind: 'mnemonic' },
  { token: '【易错点】', kind: 'pitfall' },
  { token: '【易错】', kind: 'pitfall' },
  { token: '【举一反三】', kind: 'extend' },
];

/** 冒号标记：只允许出现在行首（可带行首缩进），避免正文中的“考点：”被切开 */
const COLON_MARKER = /^[ \t\u3000]*(考点|记忆口诀|口诀|易错点|易错|举一反三)[ \t\u3000]*[：:]/;

const COLON_KIND: Record<string, AnalysisSectionKind> = {
  考点: 'term',
  记忆口诀: 'mnemonic',
  口诀: 'mnemonic',
  易错点: 'pitfall',
  易错: 'pitfall',
  举一反三: 'extend',
};

/** 代码块围栏（``` 或 ~~~，允许缩进与语言标注） */
const FENCE = /^[ \t]*(```|~~~)/;

/** 分块文本开头多余的标点与空白（如 “【口诀】：先看主语” 去掉冒号） */
const LEADING_NOISE = /^[\s：:。，,、；;]+/;

/** 编辑器「插入结构模板」使用的模板内容 */
export const ANALYSIS_TEMPLATE = '【考点】\n\n【口诀】\n\n【易错点】\n\n【举一反三】';

/** 在行内 [from, ∞) 范围内找最靠前的方括号标记 */
function findBracket(line: string, from: number): { index: number; token: string; kind: AnalysisSectionKind } | null {
  let best: { index: number; token: string; kind: AnalysisSectionKind } | null = null;
  for (const marker of BRACKET_MARKERS) {
    const index = line.indexOf(marker.token, from);
    if (index < 0) continue;
    if (!best || index < best.index) best = { index, token: marker.token, kind: marker.kind };
  }
  return best;
}

/** 去掉分块文本开头的多余标点/空白，以及结尾空白 */
function cleanSectionText(text: string): string {
  return text.replace(LEADING_NOISE, '').replace(/\s+$/, '');
}

/**
 * 把解析文本切成正文 + 若干结构化分块。
 *
 * - 标记前的内容归入 body，标记后的内容归入该分块，直到下一个标记；
 * - 同一类标记多次出现会合并到一个分块（`\n` 连接），顺序按首次出现；
 * - 内容为空的标记会被丢弃（编辑器里的空白模板不会渲染成空卡片）；
 * - 无任何标记时 `body` 为全文、`sections` 为空数组。
 *
 * @param text 题目的 analysis 文本
 */
export function parseAnalysisSections(text: string): ParsedAnalysis {
  const source = typeof text === 'string' ? text : '';
  if (source.trim() === '') return { body: '', sections: [] };

  const bodyParts: string[] = [];
  /** key 的插入顺序即分块首次出现顺序 */
  const parts = new Map<AnalysisSectionKind, string[]>();
  let current: AnalysisSectionKind | null = null;
  let inFence = false;

  /** 取当前目标缓冲区（null 表示正文），首次访问决定分块顺序 */
  const target = (kind: AnalysisSectionKind | null): string[] => {
    if (kind === null) return bodyParts;
    const existed = parts.get(kind);
    if (existed) return existed;
    const created: string[] = [];
    parts.set(kind, created);
    return created;
  };

  for (const line of source.split('\n')) {
    const isFence = FENCE.test(line);

    // 代码块内部：整行原样保留，不识别任何标记
    if (inFence) {
      target(current).push(line);
      if (isFence) inFence = false;
      continue;
    }
    if (isFence) {
      target(current).push(line);
      inFence = true;
      continue;
    }

    // 行首冒号标记：切换分块，同一行剩余内容作为首行
    const colon = COLON_MARKER.exec(line);
    if (colon) {
      current = COLON_KIND[colon[1]];
      const rest = line.slice(colon[0].length);
      if (rest.length > 0) target(current).push(rest);
      continue;
    }

    // 行内方括号标记：一行里可以有多个，按出现顺序切开
    let pos = 0;
    let hitAny = false;
    while (pos < line.length) {
      const hit = findBracket(line, pos);
      if (!hit) break;
      hitAny = true;
      const before = line.slice(pos, hit.index);
      if (before.trim().length > 0) target(current).push(before);
      current = hit.kind;
      pos = hit.index + hit.token.length;
    }
    if (!hitAny) {
      target(current).push(line);
      continue;
    }
    const tail = line.slice(pos);
    if (tail.trim().length > 0) target(current).push(tail);
  }

  const sections: AnalysisSection[] = [];
  for (const [kind, lines] of parts) {
    const sectionText = cleanSectionText(lines.join('\n'));
    if (sectionText === '') continue;
    sections.push({ kind, title: SECTION_TITLE[kind], text: sectionText });
  }

  return { body: bodyParts.join('\n').trim(), sections };
}

/** 解析文本里是否已经存在结构模板（用于编辑器避免重复插入） */
export function hasAnalysisTemplate(text: string): boolean {
  const source = typeof text === 'string' ? text : '';
  if (BRACKET_MARKERS.some((marker) => source.includes(marker.token))) return true;
  return source.split('\n').some((line) => COLON_MARKER.test(line));
}

/** 在已有解析末尾追加结构模板（已有内容先空一行），不覆盖用户内容 */
export function appendAnalysisTemplate(text: string): string {
  const base = (typeof text === 'string' ? text : '').replace(/\s+$/, '');
  return base === '' ? ANALYSIS_TEMPLATE : `${base}\n\n${ANALYSIS_TEMPLATE}`;
}

/** 从解析的【考点】分块自动提取干净的知识点标签 */
export function extractKnowledgeTags(analysis: string): string[] {
  const parsed = parseAnalysisSections(analysis);
  const term = parsed.sections.find((s) => s.kind === 'term');
  if (!term) return [];
  const raw = term.text
    .split(/[、/／,，;；\n]+/)
    .map((s) => s.replace(/^#/, '').replace(/[。！？.!?]+$/, '').trim())
    .filter((s) => s.length >= 1 && s.length <= 28);
  return Array.from(new Set(raw));
}

export interface KnowledgePointStat {
  name: string;
  questionIds: string[];
  questionCount: number;
  doneCount: number;
  totalAttempts: number;
  correctAttempts: number;
  wrongBookCount: number;
  /** null 表示尚未作答 */
  accuracy: number | null;
}

/**
 * 汇总题库内各知识点/考点的掌握情况（兼容已有 tags 与解析中的【考点】）。
 */
export function computeKnowledgeDiagnostics(
  questions: Question[],
  stats: Map<string, QuestionStat>,
): KnowledgePointStat[] {
  const map = new Map<string, KnowledgePointStat>();

  for (const q of questions) {
    if (q.type === 'material') continue;
    const points = Array.from(new Set([...q.tags, ...extractKnowledgeTags(q.analysis)]));
    if (!points.length) continue;
    const st = stats.get(q.id);
    for (const name of points) {
      let entry = map.get(name);
      if (!entry) {
        entry = {
          name,
          questionIds: [],
          questionCount: 0,
          doneCount: 0,
          totalAttempts: 0,
          correctAttempts: 0,
          wrongBookCount: 0,
          accuracy: null,
        };
        map.set(name, entry);
      }
      entry.questionIds.push(q.id);
      entry.questionCount++;
      if (st && st.total > 0) {
        entry.doneCount++;
        entry.totalAttempts += st.total;
        entry.correctAttempts += st.correct;
      }
      if (st?.inWrongBook) entry.wrongBookCount++;
    }
  }

  for (const entry of map.values()) {
    entry.accuracy = entry.totalAttempts > 0 ? entry.correctAttempts / entry.totalAttempts : null;
  }

  return Array.from(map.values());
}
