import type { Chapter, Question, QuestionStat, QuestionType } from '../db/types';
import { shuffle } from './shuffle';
import { isReviewDue } from './stats';

export type PracticeOrder = 'sequential' | 'random' | 'unanswered' | 'due' | 'wrong' | 'starred' | 'weak';

export const ORDER_LABEL: Record<PracticeOrder, string> = {
  sequential: '顺序刷题',
  random: '随机抽题',
  unanswered: '未做优先',
  due: '到期复习（遗忘曲线）',
  wrong: '只刷错题',
  starred: '只刷收藏',
  weak: '薄弱优先（正确率低）',
};

/** 题型集中分布的标准顺序 */
export const QUESTION_TYPE_ORDER: QuestionType[] = ['single', 'multiple', 'judge', 'fill', 'subjective'];

export interface PracticeFilter {
  /** 已展开为含子章节的 id 列表；null 表示不限；包含 '__none__' 表示未分类 */
  chapterIds: string[] | null;
  /** 任一命中即可 */
  tags: string[];
  types: QuestionType[];
  order: PracticeOrder;
  limit: number;
  /** 按题型指定抽题数量（设置后优先于 limit；0 或未填表示该题型不抽） */
  typeLimits?: Partial<Record<QuestionType, number>>;
  /** 按题型集中分布（单选 → 多选 → 判断 → 填空 → 简答，各题型内部仍保留 order 顺序） */
  groupByType?: boolean;
}

/** 章节树 DFS 序，用于顺序刷题（带防环保护，避免异常数据导致无限递归） */
export function chapterOrderIndex(chapters: Chapter[]): Map<string, number> {
  const byParent = new Map<string | null, Chapter[]>();
  const idSet = new Set(chapters.map((c) => c.id));
  for (const c of chapters) {
    const pid = c.parentId && idSet.has(c.parentId) ? c.parentId : null;
    byParent.set(pid, [...(byParent.get(pid) ?? []), c]);
  }
  const idx = new Map<string, number>();
  let n = 0;
  const walk = (pid: string | null) => {
    for (const c of (byParent.get(pid) ?? []).sort((a, b) => a.order - b.order)) {
      if (idx.has(c.id)) continue;
      idx.set(c.id, n++);
      walk(c.id);
    }
  };
  walk(null);
  for (const c of chapters) {
    if (!idx.has(c.id)) {
      idx.set(c.id, n++);
      walk(c.id);
    }
  }
  return idx;
}

/** 构造章节树（UI 使用，带防环保护，防止异常环形 parentId 导致章节消失或栈溢出） */
export interface ChapterNode extends Chapter {
  children: ChapterNode[];
}
export function buildChapterTree(chapters: Chapter[]): ChapterNode[] {
  const map = new Map<string, ChapterNode>();
  chapters.forEach((c) => map.set(c.id, { ...c, children: [] }));
  const createsCycle = (childId: string, parentId: string): boolean => {
    let cur: string | null | undefined = parentId;
    let guard = 0;
    while (cur && guard++ <= chapters.length) {
      if (cur === childId) return true;
      cur = map.get(cur)?.parentId;
    }
    return false;
  };
  const roots: ChapterNode[] = [];
  for (const node of map.values()) {
    const parent = node.parentId && !createsCycle(node.id, node.parentId) ? map.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sort = (list: ChapterNode[]) => {
    list.sort((a, b) => a.order - b.order);
    list.forEach((n) => sort(n.children));
  };
  sort(roots);
  return roots;
}

/** 可作答单元：排除材料题父节点本身（其子题才是作答单元） */
export function isAnswerable(q: Question) {
  return q.type !== 'material';
}

export function sortSequential(questions: Question[], chapters: Chapter[], all: Map<string, Question>): Question[] {
  const cIdx = chapterOrderIndex(chapters);
  const key = (q: Question): [number, number, number] => {
    const parent = q.parentId ? all.get(q.parentId) : undefined;
    const chap = (parent ?? q).chapterId;
    return [chap ? (cIdx.get(chap) ?? 1e9) : 1e9 + 1, (parent ?? q).createdAt, parent ? q.createdAt : 0];
  };
  return questions.slice().sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2];
  });
}

export function selectQuestions(
  questions: Question[],
  chapters: Chapter[],
  stats: Map<string, QuestionStat>,
  filter: PracticeFilter,
  rand: () => number = Math.random,
  nowMs: number = Date.now(),
): string[] {
  const all = new Map(questions.map((q) => [q.id, q]));
  const chapterSet = filter.chapterIds ? new Set(filter.chapterIds) : null;
  let pool = questions.filter((q) => {
    if (!isAnswerable(q)) return false;
    const parent = q.parentId ? all.get(q.parentId) : undefined;
    const chapterId = q.chapterId ?? parent?.chapterId ?? null;
    if (chapterSet && !chapterSet.has(chapterId ?? '__none__')) return false;
    if (filter.types.length && !filter.types.includes(q.type)) return false;
    if (filter.tags.length) {
      const tags = new Set([...q.tags, ...(parent?.tags ?? [])]);
      if (!filter.tags.some((t) => tags.has(t))) return false;
    }
    const s = stats.get(q.id);
    if (filter.order === 'wrong' && !s?.inWrongBook) return false;
    if (filter.order === 'starred' && !s?.starred) return false;
    if (filter.order === 'due' && !isReviewDue(s, nowMs)) return false;
    return true;
  });

  switch (filter.order) {
    case 'random': {
      // 将同一材料题下的子题作为整体单元洗牌，避免阅读材料时子题被打散
      const groups = new Map<string, Question[]>();
      const units: Question[][] = [];
      for (const q of pool) {
        if (q.parentId) {
          let g = groups.get(q.parentId);
          if (!g) {
            g = [];
            groups.set(q.parentId, g);
            units.push(g);
          }
          g.push(q);
        } else {
          units.push([q]);
        }
      }
      for (const g of groups.values()) g.sort((a, b) => a.createdAt - b.createdAt);
      pool = shuffle(units, rand).flat();
      break;
    }
    case 'due':
      pool = pool.slice().sort((a, b) => (stats.get(a.id)?.nextReviewAt ?? 0) - (stats.get(b.id)?.nextReviewAt ?? 0));
      break;
    case 'unanswered': {
      const seq = sortSequential(pool, chapters, all);
      pool = [...seq.filter((q) => !stats.get(q.id)?.total), ...seq.filter((q) => stats.get(q.id)?.total)];
      break;
    }
    case 'weak': {
      // 拉普拉斯平滑：0/5 (14%) 比 0/1 (33%) 更薄弱，未做为 50%
      const rate = (q: Question) => {
        const s = stats.get(q.id);
        if (!s || s.total === 0) return 0.5;
        return (s.correct + 1) / (s.total + 2);
      };
      pool = shuffle(pool, rand).sort((a, b) => rate(a) - rate(b));
      break;
    }
    default:
      pool = sortSequential(pool, chapters, all);
  }
  let picked: Question[];
  if (filter.typeLimits) {
    const byType = new Map<QuestionType, Question[]>();
    for (const q of pool) {
      const arr = byType.get(q.type);
      if (arr) arr.push(q);
      else byType.set(q.type, [q]);
    }
    const chosenIds = new Set<string>();
    const grouped: Question[] = [];
    for (const t of QUESTION_TYPE_ORDER) {
      const quota = Math.max(0, Math.floor(filter.typeLimits[t] ?? 0));
      if (quota <= 0) continue;
      const list = (byType.get(t) ?? []).slice(0, quota);
      for (const q of list) {
        chosenIds.add(q.id);
        grouped.push(q);
      }
    }
    picked = filter.groupByType ? grouped : pool.filter((q) => chosenIds.has(q.id));
  } else {
    picked = filter.limit > 0 ? pool.slice(0, filter.limit) : pool;
    if (filter.groupByType) {
      const buckets = new Map<QuestionType, Question[]>();
      for (const q of picked) {
        const arr = buckets.get(q.type);
        if (arr) arr.push(q);
        else buckets.set(q.type, [q]);
      }
      const ordered: Question[] = [];
      for (const t of QUESTION_TYPE_ORDER) {
        const arr = buckets.get(t);
        if (arr) ordered.push(...arr);
      }
      for (const [t, arr] of buckets) {
        if (!QUESTION_TYPE_ORDER.includes(t)) ordered.push(...arr);
      }
      picked = ordered;
    }
  }
  return picked.map((q) => q.id);
}

/** 生成每题的选项显示顺序；未开启乱序或题目锁定时保持原序 */
export function buildOptionOrders(
  questions: Question[],
  shuffleOptions: boolean,
  rand: () => number = Math.random,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const q of questions) {
    if (q.type !== 'single' && q.type !== 'multiple') continue;
    const ids = q.options.map((o) => o.id);
    out[q.id] = shuffleOptions && q.allowShuffle ? shuffle(ids, rand) : ids;
  }
  return out;
}
