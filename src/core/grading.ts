import type { GradingRules, Question, SelfGrade } from '../db/types';

export interface GradeResult {
  /** null 表示需要人工自评（主观题）或题目未设置答案 */
  correct: boolean | null;
  /** 得分比例 0~1 */
  ratio: number;
}

const PUNCT = /[\s.,;:!?'"`~\-_()（）【】[\]{}，。；：！？、“”‘’《》<>·…]/g;

export function normalizeFill(text: string, rules: Pick<GradingRules, 'fillIgnoreCase' | 'fillIgnorePunct'>): string {
  let t = text.normalize('NFKC').trim();
  if (rules.fillIgnoreCase) t = t.toLowerCase();
  if (rules.fillIgnorePunct) t = t.replace(PUNCT, '');
  return t;
}

/** 某一空的可接受答案列表（用 | 分隔多个等价答案） */
export function blankAlternatives(answer: string): string[] {
  return answer
    .split('|')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 二分图最大匹配（匈牙利算法），返回每个左侧节点（用户作答空）是否成功匹配 */
function bipartiteMatchFlags(adj: number[][], rightCount: number): boolean[] {
  const matchR = new Array<number>(rightCount).fill(-1);
  const dfs = (u: number, visited: boolean[]): boolean => {
    for (const v of adj[u]) {
      if (visited[v]) continue;
      visited[v] = true;
      if (matchR[v] === -1 || dfs(matchR[v], visited)) {
        matchR[v] = u;
        return true;
      }
    }
    return false;
  };
  for (let u = 0; u < adj.length; u++) {
    dfs(u, new Array<boolean>(rightCount).fill(false));
  }
  const matchedLeft = new Array<boolean>(adj.length).fill(false);
  for (const u of matchR) {
    if (u >= 0) matchedLeft[u] = true;
  }
  return matchedLeft;
}

/** 逐空判定填空题每空是否正确（无序模式与判分复用同一二分图最大匹配，确保 UI 与得分一致） */
export function gradeFillBlanks(q: Question, response: string[], rules: GradingRules): boolean[] {
  const blanks = q.answer.map((a) => blankAlternatives(a).map((x) => normalizeFill(x, rules)));
  const given = q.answer.map((_, i) => normalizeFill(response[i] ?? '', rules));
  if (blanks.length === 0) return [];
  if (rules.fillOrderless) {
    // 多空可互换顺序：二分图最大匹配，避免候选答案有交集时贪心误判
    const adj: number[][] = given.map((g) => {
      if (!g) return [];
      const edges: number[] = [];
      blanks.forEach((alts, i) => {
        if (alts.includes(g)) edges.push(i);
      });
      return edges;
    });
    return bipartiteMatchFlags(adj, blanks.length);
  }
  return blanks.map((alts, i) => Boolean(given[i] && alts.includes(given[i])));
}

function gradeFill(q: Question, response: string[], rules: GradingRules): GradeResult {
  if (q.answer.length === 0) return { correct: null, ratio: 0 };
  const flags = gradeFillBlanks(q, response, rules);
  const matched = flags.filter(Boolean).length;
  const ratio = matched / flags.length;
  return { correct: ratio === 1, ratio };
}

function gradeMultiple(q: Question, response: string[], rules: GradingRules): GradeResult {
  const answer = new Set(q.answer);
  if (answer.size === 0) return { correct: null, ratio: 0 };
  const picked = new Set(response);
  if (picked.size === 0) return { correct: false, ratio: 0 };
  for (const p of picked) if (!answer.has(p)) return { correct: false, ratio: 0 };
  if (picked.size === answer.size) return { correct: true, ratio: 1 };
  // 少选且无错选
  switch (rules.multiple) {
    case 'proportional':
      return { correct: false, ratio: picked.size / answer.size };
    case 'fixed': {
      const r = Number.isFinite(rules.partialRatio) ? rules.partialRatio : 0;
      return { correct: false, ratio: Math.max(0, Math.min(1, r)) };
    }
    default:
      return { correct: false, ratio: 0 };
  }
}

export function selfGradeRatio(g: SelfGrade): number {
  return g === 'right' ? 1 : g === 'partial' ? 0.5 : 0;
}

export function grade(q: Question, response: string[], rules: GradingRules, selfGrade?: SelfGrade | null): GradeResult {
  switch (q.type) {
    case 'single':
    case 'judge':
      if (!q.answer.length || !q.answer[0]) return { correct: null, ratio: 0 };
      return response.length === 1 && response[0] === q.answer[0]
        ? { correct: true, ratio: 1 }
        : { correct: false, ratio: 0 };
    case 'multiple':
      return gradeMultiple(q, response, rules);
    case 'fill':
      return gradeFill(q, response, rules);
    case 'subjective':
      if (!selfGrade) return { correct: null, ratio: 0 };
      return { correct: selfGrade === 'right', ratio: selfGradeRatio(selfGrade) };
    default:
      return { correct: null, ratio: 0 };
  }
}

export function isAnswered(q: Question, response: string[] | undefined): boolean {
  if (!response || response.length === 0) return false;
  if (q.type === 'fill' || q.type === 'subjective') return response.some((r) => r.trim().length > 0);
  return true;
}
