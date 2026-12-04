import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, FolderPlus, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import type { Chapter } from '../db/types';
import { addChapter, deleteChapter, descendantChapterIds, moveChapter, renameChapter } from '../db/repo';
import { buildChapterTree, type ChapterNode } from '../core/session';
import { IconButton, confirmDialog, cx, promptDialog } from './ui';

export function ChapterTree({
  bankId,
  chapters,
  counts,
  selected,
  onSelect,
  total,
  unassigned,
}: {
  bankId: string;
  chapters: Chapter[];
  /** 章节 id → 含子章节的题数 */
  counts: Map<string, number>;
  /** '' = 全部，'__none__' = 未分类 */
  selected: string;
  onSelect: (id: string) => void;
  total: number;
  unassigned: number;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const tree = buildChapterTree(chapters);

  const add = async (parentId: string | null) => {
    const name = await promptDialog(parentId ? '新建子章节' : '新建章节');
    if (!name) return;
    await addChapter(bankId, parentId, name);
    if (parentId) setCollapsed((s) => new Set([...s].filter((x) => x !== parentId)));
  };

  const row = (label: string, id: string, count: number, depth = 0, node?: ChapterNode) => {
    const hasChildren = !!node?.children.length;
    const isCollapsed = collapsed.has(id);
    return (
      <div key={id || 'all'}>
        <div
          className={cx(
            'group relative flex cursor-pointer items-center gap-1 rounded-lg py-1.5 pr-1 text-sm transition-colors',
            selected === id ? 'bg-surface2/90 font-semibold text-fg' : 'text-muted hover:bg-surface2/50 hover:text-fg',
          )}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => onSelect(id)}
        >
          {node ? (
            <button
              type="button"
              className={cx('flex h-5 w-5 items-center justify-center text-muted', !hasChildren && 'invisible')}
              onClick={(e) => {
                e.stopPropagation();
                setCollapsed((s) => {
                  const n = new Set(s);
                  if (n.has(id)) n.delete(id);
                  else n.add(id);
                  return n;
                });
              }}
            >
              {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            </button>
          ) : (
            <span className="w-5" />
          )}
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <span className={cx('px-1 text-xs text-muted tabular-nums', node && 'sm:group-hover:hidden')}>{count}</span>
          {node && (
            <IconButton
              title="章节操作"
              className="inline-flex h-6 w-6 sm:hidden sm:group-hover:inline-flex"
              onClick={(e) => {
                e.stopPropagation();
                setMenu(menu === id ? null : id);
              }}
            >
              <MoreHorizontal size={14} />
            </IconButton>
          )}
          {menu === id && node && (
            <>
              <div className="fixed inset-0 z-10" onClick={(e) => { e.stopPropagation(); setMenu(null); }} />
              <div
                className="absolute right-0 top-8 z-20 w-36 rounded-xl border border-line bg-surface py-1 text-sm font-normal text-fg shadow-lg"
                onMouseLeave={() => setMenu(null)}
                onClick={(e) => e.stopPropagation()}
              >
              {[
                { icon: FolderPlus, label: '新建子章节', run: () => add(id) },
                {
                  icon: Pencil,
                  label: '重命名',
                  run: async () => {
                    const name = await promptDialog('重命名章节', node.name);
                    if (name) await renameChapter(id, name);
                  },
                },
                { icon: ArrowUp, label: '上移', run: () => moveChapter(id, -1) },
                { icon: ArrowDown, label: '下移', run: () => moveChapter(id, 1) },
                {
                  icon: Trash2,
                  label: '删除',
                  run: async () => {
                    if (await confirmDialog(`删除章节「${node.name}」？`, '其子章节一并删除，章节内的题目会移到“未分类”，不会被删除。', { danger: true, okText: '删除' })) {
                      const doomed = descendantChapterIds(chapters, id);
                      await deleteChapter(id);
                      if (doomed.includes(selected)) onSelect('');
                    }
                  },
                },
              ].map((a) => (
                <button
                  key={a.label}
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-surface2"
                  onClick={() => {
                    setMenu(null);
                    a.run();
                  }}
                >
                  <a.icon size={14} /> {a.label}
                </button>
              ))}
              </div>
            </>
          )}
        </div>
        {node && !isCollapsed && node.children.map((c) => row(c.name, c.id, counts.get(c.id) ?? 0, depth + 1, c))}
      </div>
    );
  };

  return (
    <div className="space-y-0.5">
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">章节</span>
        <IconButton title="新建章节" className="h-6 w-6" onClick={() => add(null)}>
          <FolderPlus size={14} />
        </IconButton>
      </div>
      {row('全部题目', '', total)}
      {tree.map((n) => row(n.name, n.id, counts.get(n.id) ?? 0, 0, n))}
      {unassigned > 0 && row('未分类', '__none__', unassigned)}
    </div>
  );
}
