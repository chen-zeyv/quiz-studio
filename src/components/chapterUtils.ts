import type { Chapter } from '../db/types';
import { buildChapterTree, type ChapterNode } from '../core/session';

/** 把章节树拍平为带缩进的下拉选项 */
export function flattenChapters(chapters: Chapter[]): { id: string; label: string; depth: number }[] {
  const out: { id: string; label: string; depth: number }[] = [];
  const walk = (nodes: ChapterNode[], depth: number) => {
    for (const n of nodes) {
      out.push({ id: n.id, label: `${'　'.repeat(depth)}${n.name}`, depth });
      walk(n.children, depth + 1);
    }
  };
  walk(buildChapterTree(chapters), 0);
  return out;
}

export function chapterPathName(chapters: Chapter[], id: string | null): string {
  if (!id) return '未分类';
  const map = new Map(chapters.map((c) => [c.id, c]));
  const names: string[] = [];
  let cur = map.get(id);
  let guard = 0;
  while (cur && guard++ < 20) {
    names.unshift(cur.name);
    cur = cur.parentId ? map.get(cur.parentId) : undefined;
  }
  return names.join(' / ') || '未分类';
}
