import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BarChart3,
  BookOpenText,
  ChevronLeft,
  ClipboardList,
  Download,
  FileStack,
  FileUp,
  FolderOpen,
  GraduationCap,
  ListChecks,
  Loader2,
  Pencil,
  Play,
  Plus,
  Printer,
  Search,
  Settings2,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type Paper, type Question, type QuestionStat, type QuestionType, type SessionKind, type SourceFile } from '../db/types';
import { batchUpdateQuestions, clearStagedMedia, deleteBank, deletePaper, deleteQuestions, deleteSourceFile, descendantChapterIds, renameTag, toggleStar } from '../db/repo';
import { isReviewDue } from '../core/stats';
import { computeKnowledgeDiagnostics, parseAnalysisSections } from '../core/analysis';
import { triggerFeedback } from '../core/feedback';
import { startListSession, startPaperExam } from '../db/sessionService';
import { SUPPORTED_FILE_ACCEPT, parseUploadedFile } from '../io/parseFile';
import { importParsed } from '../io/convert';
import { downloadBlob, exportCramSheetMarkdown, importQBankZip, mergeData } from '../io/qbank';
import { useUI } from '../store/ui';
import { ChapterTree } from '../components/ChapterTree';
import { QuestionEditor } from '../components/QuestionEditor';
import { PracticeSetup } from '../components/PracticeSetup';
import { BankSettings, type BankSettingsTab } from '../components/BankSettings';
import { PaperModal } from '../components/PaperModal';
import { PrintModal } from '../components/PrintModal';
import { chapterPathName, flattenChapters } from '../components/chapterUtils';
import { Badge, Button, Card, EmptyState, IconButton, Input, Modal, Select, confirmDialog, cx, promptDialog, toast } from '../components/ui';

export function plainText(md: string, max = 120): string {
  const t = md
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' [图片] ')
    .replace(/\$\$([\s\S]*?)\$\$/g, ' $1 ')
    .replace(/[#>*_`$]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

const PAGE = 100;

export function BankPage({ bankId }: { bankId: string }) {
  const { navigate, prefs } = useUI();
  const bank = useLiveQuery(async () => (await db.banks.get(bankId)) ?? null, [bankId]);
  const data = useLiveQuery(async () => {
    const [questions, chapters, stats, papers, sessions, sourceFiles] = await Promise.all([
      db.questions.where('bankId').equals(bankId).toArray(),
      db.chapters.where('bankId').equals(bankId).toArray(),
      db.stats.where('bankId').equals(bankId).toArray(),
      db.papers.where('bankId').equals(bankId).toArray(),
      db.sessions.where('bankId').equals(bankId).toArray(),
      db.sourceFiles.where('bankId').equals(bankId).reverse().sortBy('importedAt'),
    ]);
    return { questions, chapters, stats: new Map(stats.map((s) => [s.questionId, s])), papers, sessions, sourceFiles };
  }, [bankId]);

  const [tab, setTab] = useState<'questions' | 'knowledge' | 'files' | 'papers'>('questions');
  const [chapter, setChapter] = useState('');
  const [fileFilter, setFileFilter] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search), 150);
    return () => window.clearTimeout(t);
  }, [search]);
  const [typeFilter, setTypeFilter] = useState<QuestionType | ''>('');
  const [statusFilter, setStatusFilter] = useState<'' | 'unanswered' | 'wrong' | 'starred' | 'due'>('');
  const [tagFilter, setTagFilter] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mobileSelect, setMobileSelect] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [editor, setEditor] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });
  const [setup, setSetup] = useState<{ open: boolean; kind: SessionKind }>({ open: false, kind: 'practice' });
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: BankSettingsTab }>({ open: false, tab: 'basic' });
  const [paperModal, setPaperModal] = useState<{ open: boolean; paper: Paper | null; ids: string[] }>({ open: false, paper: null, ids: [] });
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [historyPaper, setHistoryPaper] = useState<Paper | null>(null);
  const [printPaper, setPrintPaper] = useState<Paper | null>(null);
  const [chapterSheet, setChapterSheet] = useState(false);

  const questions = data?.questions ?? [];
  const chapters = data?.chapters ?? [];
  const qmap = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);

  const { counts, unassigned, units } = useMemo(() => {
    const counts = new Map<string, number>();
    const parentOf = new Map(chapters.map((c) => [c.id, c.parentId]));
    let unassigned = 0;
    let units = 0;
    for (const q of questions) {
      if (q.type === 'material') continue;
      units++;
      const cid = q.chapterId ?? (q.parentId ? qmap.get(q.parentId)?.chapterId : null) ?? null;
      if (!cid) {
        unassigned++;
        continue;
      }
      let cur: string | null | undefined = cid;
      let guard = 0;
      while (cur && guard++ < 30) {
        counts.set(cur, (counts.get(cur) ?? 0) + 1);
        cur = parentOf.get(cur);
      }
    }
    return { counts, unassigned, units };
  }, [questions, chapters, qmap]);

  const tagCounts = useMemo(() => {
    const m = new Map<string, number>();
    questions.forEach((q) => q.tags.forEach((t) => m.set(t, (m.get(t) ?? 0) + 1)));
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [questions]);

  const filtered = useMemo(() => {
    const chapterSet = chapter && chapter !== '__none__' ? new Set(descendantChapterIds(chapters, chapter)) : null;
    const kw = debouncedSearch.trim().toLowerCase();
    const nowMs = Date.now();
    const list = questions.filter((q) => {
      const cid = q.chapterId ?? (q.parentId ? qmap.get(q.parentId)?.chapterId : null) ?? null;
      if (chapter === '__none__' && cid) return false;
      if (chapterSet && (!cid || !chapterSet.has(cid))) return false;
      if (fileFilter && q.sourceFileId !== fileFilter) return false;
      if (typeFilter && q.type !== typeFilter) return false;
      if (tagFilter && !q.tags.includes(tagFilter)) return false;
      if (statusFilter) {
        const st = data?.stats.get(q.id);
        if (statusFilter === 'unanswered' && (q.type === 'material' || (st?.total ?? 0) > 0)) return false;
        if (statusFilter === 'wrong' && !st?.inWrongBook) return false;
        if (statusFilter === 'starred' && !st?.starred) return false;
        if (statusFilter === 'due' && !isReviewDue(st, nowMs)) return false;
      }
      if (kw) {
        const hay = [q.stem, q.analysis, ...q.options.map((o) => o.text), ...q.tags].join(' ').toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
    // 材料子题紧跟父题
    return list.sort((a, b) => {
      const pa = a.parentId ? qmap.get(a.parentId) : undefined;
      const pb = b.parentId ? qmap.get(b.parentId) : undefined;
      return (pa ?? a).createdAt - (pb ?? b).createdAt || (pa ? a.createdAt : 0) - (pb ? b.createdAt : 0);
    });
  }, [questions, chapters, chapter, fileFilter, debouncedSearch, typeFilter, statusFilter, tagFilter, qmap, data?.stats]);

  if (bank === null) {
    return <EmptyState title="题库不存在" action={<Button onClick={() => navigate({ name: 'home' })}>返回</Button>} />;
  }
  if (bank === undefined || !data) return <div className="p-8 text-sm text-muted">加载中…</div>;

  const selIds = Array.from(selected);
  const allSelected = filtered.length > 0 && filtered.every((q) => selected.has(q.id));
  const toggleSel = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  /** 选中的作答单元（材料题展开为子题） */
  const selectedUnits = () => {
    const out: string[] = [];
    for (const q of filtered) {
      if (!selected.has(q.id)) continue;
      if (q.type === 'material') questions.filter((c) => c.parentId === q.id).forEach((c) => out.push(c.id));
      else out.push(q.id);
    }
    return Array.from(new Set(out));
  };

  const startSelected = async (kind: SessionKind) => {
    const ids = selectedUnits();
    if (!ids.length) return toast('所选项目中没有可作答的题目', 'bad');
    const s = await startListSession(bankId, ids, `${bank.name} · 所选 ${ids.length} 题`, prefs.shuffleOptions, kind);
    if (s) navigate({ name: 'session', sessionId: s.id });
  };

  return (
    <div className="flex h-full flex-col">
      <header className="border-b border-line/80 bg-surface px-4 pb-0 pt-3.5 sm:px-8 sm:pt-5">
        <div className="mb-3 flex flex-wrap items-center gap-2 sm:mb-3.5 sm:gap-3">
          <IconButton title="返回" onClick={() => navigate({ name: 'home' })}>
            <ChevronLeft size={20} />
          </IconButton>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-bold sm:text-xl">{bank.name}</h1>
            <p className="text-[11px] text-muted tabular-nums sm:mt-0.5 sm:text-xs">
              {units} 题 · {chapters.length} 章节{data.papers.length > 0 ? ` · ${data.papers.length} 套卷` : ''}
            </p>
          </div>
          <div className="hidden items-center gap-1.5 sm:flex">
            <Button size="sm" variant="primary" icon={<Play size={14} />} onClick={() => setSetup({ open: true, kind: 'practice' })} disabled={!units}>
              练习
            </Button>
            <Button size="sm" variant="soft" icon={<BookOpenText size={14} />} onClick={() => setSetup({ open: true, kind: 'memorize' })} disabled={!units}>
              背题
            </Button>
            <Button size="sm" icon={<GraduationCap size={14} />} onClick={() => setSetup({ open: true, kind: 'exam' })} disabled={!units}>
              模考
            </Button>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 sm:ml-1 sm:border-l sm:border-line/70 sm:pl-2">
            <IconButton
              title="打印 / 导出 PDF"
              className="hidden sm:inline-flex"
              disabled={!filtered.length}
              onClick={() =>
                setPrintPaper({
                  id: '__filtered__',
                  bankId,
                  name: chapter === '__none__' ? '未分类题目' : chapter ? chapterPathName(chapters, chapter) : '全部题目',
                  items: filtered.filter((q) => q.type !== 'material').map((q) => ({ questionId: q.id, score: 1 })),
                  durationMin: 0,
                  grading: null,
                  createdAt: 0,
                  updatedAt: 0,
                })
              }
            >
              <Printer size={17} />
            </IconButton>
            <IconButton title="题库清洗修复" onClick={() => setSettingsModal({ open: true, tab: 'repair' })}>
              <Wrench size={17} />
            </IconButton>
            <IconButton title="导入 / 导出" onClick={() => navigate({ name: 'io', bankId })}>
              <Upload size={17} />
            </IconButton>
            <IconButton title="题库设置" onClick={() => setSettingsModal({ open: true, tab: 'basic' })}>
              <Settings2 size={17} />
            </IconButton>
            <IconButton
              title="删除题库"
              onClick={async () => {
                if (await confirmDialog(`删除题库「${bank.name}」？`, '题目、章节、套卷与全部作答记录都会被永久删除，建议先导出备份。', { danger: true, okText: '永久删除' })) {
                  await deleteBank(bankId);
                  navigate({ name: 'home' });
                  toast('题库已删除');
                }
              }}
            >
              <Trash2 size={17} />
            </IconButton>
          </div>
        </div>

        <div className="mb-3 grid grid-cols-3 gap-2 sm:hidden">
          <Button size="sm" variant="primary" className="h-9.5" icon={<Play size={14} />} onClick={() => setSetup({ open: true, kind: 'practice' })} disabled={!units}>
            练习
          </Button>
          <Button size="sm" variant="soft" className="h-9.5" icon={<BookOpenText size={14} />} onClick={() => setSetup({ open: true, kind: 'memorize' })} disabled={!units}>
            背题
          </Button>
          <Button size="sm" className="h-9.5" icon={<GraduationCap size={14} />} onClick={() => setSetup({ open: true, kind: 'exam' })} disabled={!units}>
            模考
          </Button>
        </div>

        <div className="grid grid-cols-4 sm:flex sm:gap-1">
          {(
            [
              ['questions', '题目', ListChecks],
              ['knowledge', '考点', BarChart3],
              ['files', `文件`, FolderOpen],
              ['papers', `套卷`, FileStack],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={cx(
                'flex items-center justify-center gap-1 border-b-2 px-2 pb-2.5 text-xs transition-colors sm:px-3.5 sm:text-sm',
                tab === k ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted hover:text-fg',
              )}
            >
              <Icon size={14} className="shrink-0" />
              <span>{label}</span>
              {k === 'files' && data.sourceFiles.length > 0 && <span className="text-[10px] opacity-70 tabular-nums">{data.sourceFiles.length}</span>}
              {k === 'papers' && data.papers.length > 0 && <span className="text-[10px] opacity-70 tabular-nums">{data.papers.length}</span>}
            </button>
          ))}
        </div>
      </header>

      {tab === 'questions' ? (
        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-60 shrink-0 overflow-y-auto border-r border-line bg-bg/50 px-3 py-4 md:block xl:w-64">
            <ChapterTree
              bankId={bankId}
              chapters={chapters}
              counts={counts}
              selected={chapter}
              onSelect={(id) => {
                setChapter(id);
                setSelected(new Set());
                setShown(PAGE);
              }}
              total={units}
              unassigned={unassigned}
            />
            {tagCounts.length > 0 && (
              <div className="mt-6">
                <div className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-muted">标签</div>
                <div className="flex flex-wrap gap-1 px-1">
                  {tagCounts.map(([t, n]) => (
                    <button
                      key={t}
                      type="button"
                      title="点击筛选，双击重命名"
                      onClick={() => setTagFilter(tagFilter === t ? '' : t)}
                      onDoubleClick={async () => {
                        const to = await promptDialog(`重命名标签 #${t}`, t, '留空取消；与已有标签同名时会合并');
                        if (to && to !== t) {
                          await renameTag(bankId, t, to);
                          if (tagFilter === t) setTagFilter(to);
                          toast('标签已更新', 'ok');
                        }
                      }}
                      className={cx('rounded-full border px-2 py-0.5 text-xs', tagFilter === t ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted hover:bg-surface2')}
                    >
                      #{t} <span className="opacity-60">{n}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>

          <section className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3 sm:px-6">
              <Button size="sm" variant={chapter ? 'soft' : 'secondary'} className="md:hidden" onClick={() => setChapterSheet(true)}>
                {chapter === '__none__' ? '未分类' : chapter ? chapterPathName(chapters, chapter) : '全部章节'} ▾
              </Button>
              <div className="relative min-w-[140px] flex-1 sm:w-64 sm:flex-none">
                <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-muted" />
                <Input className="pl-8" placeholder="搜题干 / 解析" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              <Select className="min-w-[110px] flex-1 sm:w-32 sm:flex-none" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as QuestionType | '')}>
                <option value="">全部题型</option>
                {(Object.keys(QUESTION_TYPE_LABEL) as QuestionType[]).map((t) => (
                  <option key={t} value={t}>
                    {QUESTION_TYPE_LABEL[t]}
                  </option>
                ))}
              </Select>
              <Select className="min-w-[110px] flex-1 sm:w-32 sm:flex-none" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as '' | 'unanswered' | 'wrong' | 'starred' | 'due')}>
                <option value="">全部状态</option>
                <option value="unanswered">未做题目</option>
                <option value="wrong">错题本中</option>
                <option value="starred">已收藏</option>
                <option value="due">待复习</option>
              </Select>
              {tagFilter && (
                <Badge tone="primary">
                  #{tagFilter}
                  <button type="button" className="ml-1" onClick={() => setTagFilter('')}>
                    ×
                  </button>
                </Badge>
              )}
              {fileFilter && (
                <Badge tone="warn">
                  文件：{data.sourceFiles.find((f) => f.id === fileFilter)?.name ?? '已删文件'}
                  <button type="button" className="ml-1" onClick={() => setFileFilter('')}>
                    ×
                  </button>
                </Badge>
              )}
              <span className="text-xs text-muted tabular-nums sm:text-sm">{filtered.length} 条</span>
              <div className="ml-auto flex items-center gap-1.5">
                {filtered.length > 0 && (
                  <Button
                    size="sm"
                    variant={mobileSelect ? 'soft' : 'ghost'}
                    className="sm:hidden"
                    onClick={() => {
                      setMobileSelect((v) => {
                        if (v) setSelected(new Set());
                        return !v;
                      });
                    }}
                  >
                    {mobileSelect ? '完成' : '多选'}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus size={15} />}
                  onClick={() => setEditor({ open: true, id: null })}
                >
                  <span className="sm:hidden">新建</span>
                  <span className="hidden sm:inline">新建题目</span>
                </Button>
              </div>
            </div>

            {selected.size > 0 && (
              <div className="no-scrollbar flex items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-line bg-primary-soft px-4 py-2 text-sm sm:flex-wrap sm:px-6">
                <span className="font-medium text-primary">已选 {selected.size} 项</span>
                <Button size="sm" onClick={() => startSelected('practice')}>
                  练习所选
                </Button>
                <Button size="sm" onClick={() => startSelected('memorize')}>
                  背所选
                </Button>
                <Button
                  size="sm"
                  icon={<ClipboardList size={14} />}
                  onClick={() => {
                    const ids = selectedUnits();
                    if (!ids.length) return toast('所选项目中没有可加入套卷的题目', 'bad');
                    setPaperModal({ open: true, paper: null, ids });
                  }}
                >
                  组成套卷
                </Button>
                <Button size="sm" onClick={() => setMoveOpen(true)}>
                  移动到章节
                </Button>
                <Button
                  size="sm"
                  icon={<Tag size={14} />}
                  onClick={async () => {
                    const t = await promptDialog('为所选题目添加标签', '', '多个标签用逗号分隔');
                    if (!t) return;
                    await batchUpdateQuestions(selIds, { addTags: t.split(/[,，\s]+/).filter(Boolean) });
                    toast('已添加标签', 'ok');
                  }}
                >
                  加标签
                </Button>
                <Button
                  size="sm"
                  onClick={async () => {
                    const t = await promptDialog('从所选题目移除标签', tagFilter);
                    if (!t) return;
                    await batchUpdateQuestions(selIds, { removeTags: t.split(/[,，\s]+/).filter(Boolean) });
                    toast('已移除标签', 'ok');
                  }}
                >
                  去标签
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 size={14} />}
                  onClick={async () => {
                    if (await confirmDialog(`删除所选 ${selected.size} 道题？`, '材料题的小题会一并删除。', { danger: true, okText: '删除' })) {
                      await deleteQuestions(selIds);
                      setSelected(new Set());
                      toast('已删除');
                    }
                  }}
                >
                  删除
                </Button>
                <button type="button" className="ml-auto text-muted hover:text-fg" onClick={() => setSelected(new Set())}>
                  取消选择
                </button>
              </div>
            )}

            <div className="flex-1 overflow-y-auto">
              {filtered.length === 0 ? (
                <EmptyState
                  icon={<ListChecks size={36} />}
                  title={questions.length ? '没有匹配题目' : '题库为空'}
                  action={
                    !questions.length && (
                      <div className="flex gap-2">
                        <Button onClick={() => navigate({ name: 'io', bankId })}>批量导入</Button>
                        <Button variant="primary" onClick={() => setEditor({ open: true, id: null })}>
                          新建题目
                        </Button>
                      </div>
                    )
                  }
                />
              ) : (
                <table className="w-full text-sm">
                  <thead className={cx('sticky top-0 z-10 bg-bg text-left text-xs text-muted', !mobileSelect && 'hidden sm:table-header-group')}>
                    <tr className="border-b border-line">
                      <th className={cx('w-9 py-2 pl-4 sm:w-10 sm:pl-6', !mobileSelect && 'hidden sm:table-cell')}>
                        <input
                          type="checkbox"
                          checked={allSelected}
                          onChange={() => setSelected(allSelected ? new Set() : new Set(filtered.map((q) => q.id)))}
                          className="accent-[var(--primary)]"
                        />
                      </th>
                      <th className="py-2">题目</th>
                      <th className="hidden w-36 py-2 sm:table-cell">章节</th>
                      <th className="hidden w-24 py-2 sm:table-cell">作答</th>
                      <th className="w-18 py-2 pr-4 sm:w-28 sm:pr-6" />
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.slice(0, shown).map((q: Question) => {
                      const s = data.stats.get(q.id);
                      const acc = s && s.total ? Math.round((s.correct / s.total) * 100) : null;
                      const chName = chapterPathName(chapters, q.chapterId);
                      return (
                        <tr key={q.id} className={cx('group border-b border-line/70 hover:bg-surface', selected.has(q.id) && 'bg-primary-soft/50')}>
                          <td className={cx('py-3 pl-4 align-top sm:py-2.5 sm:pl-6', !mobileSelect && 'hidden sm:table-cell')}>
                            <input type="checkbox" checked={selected.has(q.id)} onChange={() => toggleSel(q.id)} className="mt-1 accent-[var(--primary)]" />
                          </td>
                          <td
                            className={cx('cursor-pointer py-3 pr-2 sm:py-2.5 sm:pl-0 sm:pr-4', !mobileSelect && 'pl-4')}
                            onClick={() => (mobileSelect ? toggleSel(q.id) : setEditor({ open: true, id: q.id }))}
                          >
                            <div className={cx('flex items-start gap-2', q.parentId && 'pl-4 sm:pl-6')}>
                              <Badge tone={q.type === 'material' ? 'warn' : 'default'} className="mt-0.5 shrink-0">
                                {q.parentId ? '└ ' : ''}
                                {QUESTION_TYPE_LABEL[q.type]}
                              </Badge>
                              <div className="min-w-0">
                                <div className="line-clamp-2">{plainText(q.stem) || <span className="text-muted">（空题干）</span>}</div>
                                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted sm:hidden">
                                  {chName && <span className="max-w-[140px] truncate">{chName}</span>}
                                  <span>{q.type === 'material' ? '材料' : s && s.total ? `${s.total}次 · ${acc}%` : '未做'}</span>
                                </div>
                                {(q.tags.length > 0 || s?.inWrongBook || q.version > 1) && (
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {s?.inWrongBook && <Badge tone="bad">错题</Badge>}
                                    {q.version > 1 && <Badge>v{q.version}</Badge>}
                                    {q.tags.slice(0, 4).map((t) => (
                                      <span key={t} className="text-xs text-muted">
                                        #{t}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="hidden py-2.5 align-top text-xs text-muted sm:table-cell">
                            <span className="line-clamp-2">{chName}</span>
                          </td>
                          <td className="hidden py-2.5 align-top text-xs text-muted sm:table-cell">
                            {q.type === 'material' ? '—' : s && s.total ? `${s.total} 次 · ${acc}%` : '未做'}
                          </td>
                          <td className="py-2 pr-4 text-right align-top sm:pr-6">
                            <div className="flex justify-end gap-0.5">
                              {q.type !== 'material' && (
                                <IconButton title={s?.starred ? '取消收藏' : '收藏'} onClick={() => toggleStar(q.id, bankId)}>
                                  <Star size={15} className={s?.starred ? 'fill-warn text-warn' : ''} />
                                </IconButton>
                              )}
                              <IconButton title="编辑" className="hidden sm:inline-flex" onClick={() => setEditor({ open: true, id: q.id })}>
                                <Pencil size={15} />
                              </IconButton>
                              <IconButton
                                title="删除"
                                onClick={async () => {
                                  if (await confirmDialog('删除这道题？', plainText(q.stem, 60), { danger: true, okText: '删除' })) await deleteQuestions([q.id]);
                                }}
                              >
                                <Trash2 size={15} />
                              </IconButton>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              {filtered.length > shown && (
                <div className="py-4 text-center">
                  <Button onClick={() => setShown((n) => n + PAGE)}>显示更多（剩余 {filtered.length - shown}）</Button>
                </div>
              )}
            </div>
          </section>
        </div>
      ) : tab === 'knowledge' ? (
        <KnowledgeTab
          bankId={bankId}
          bankName={bank.name}
          questions={questions}
          stats={data.stats}
          onStart={async (ids, title, kind) => {
            const s = await startListSession(bankId, ids, title, prefs.shuffleOptions, kind);
            if (s) navigate({ name: 'session', sessionId: s.id });
          }}
        />
      ) : tab === 'files' ? (
        <FilesTab
          bankId={bankId}
          bankName={bank.name}
          files={data.sourceFiles}
          questions={questions}
          onPractice={async (sf, kind) => {
            const ids = questions.filter((q) => q.sourceFileId === sf.id && q.type !== 'material').map((q) => q.id);
            if (!ids.length) return toast('该文件下暂无可作答题目', 'bad');
            const s = await startListSession(bankId, ids, `${bank.name} · ${sf.name}`, prefs.shuffleOptions, kind);
            if (s) navigate({ name: 'session', sessionId: s.id });
          }}
          onFilterQuestions={(sf) => {
            setFileFilter(sf.id);
            setChapter('');
            setTab('questions');
          }}
        />
      ) : (
        <PapersTab
          papers={data.papers}
          sessions={data.sessions}
          onStart={async (p) => {
            const s = await startPaperExam(p.id, prefs.shuffleOptions);
            if (!s) return toast('套卷中的题目已不存在', 'bad');
            navigate({ name: 'session', sessionId: s.id });
          }}
          onEdit={(p) => setPaperModal({ open: true, paper: p, ids: [] })}
          onHistory={setHistoryPaper}
          onPrint={setPrintPaper}
          onDelete={async (p) => {
            if (await confirmDialog(`删除套卷「${p.name}」？`, '只删除套卷编排，题目本身与作答记录保留。', { danger: true, okText: '删除' })) await deletePaper(p.id);
          }}
          onCreate={() => {
            setTab('questions');
            toast('在题目列表中勾选题目后，点击“组成套卷”');
          }}
        />
      )}

      <PrintModal
        open={!!printPaper}
        onClose={() => setPrintPaper(null)}
        title={printPaper ? `${bank.name} · ${printPaper.name}` : ''}
        questions={printPaper ? printPaper.items.map((i) => qmap.get(i.questionId)).filter((q): q is Question => !!q) : []}
        parents={qmap}
      />

      <QuestionEditor
        open={editor.open}
        onClose={() => setEditor({ open: false, id: null })}
        bankId={bankId}
        questionId={editor.id}
        defaultChapterId={chapter && chapter !== '__none__' ? chapter : null}
      />
      <PracticeSetup
        open={setup.open}
        onClose={() => setSetup((s) => ({ ...s, open: false }))}
        bankId={bankId}
        initialKind={setup.kind}
        initialChapterId={chapter || null}
      />
      <BankSettings open={settingsModal.open} initialTab={settingsModal.tab} onClose={() => setSettingsModal((m) => ({ ...m, open: false }))} bank={bank} />
      <PaperModal
        open={paperModal.open}
        onClose={() => {
          setPaperModal({ open: false, paper: null, ids: [] });
          setSelected(new Set());
        }}
        bankId={bankId}
        paper={paperModal.paper}
        questionIds={paperModal.ids}
      />
      <Modal
        open={moveOpen}
        onClose={() => setMoveOpen(false)}
        title={`移动 ${selected.size} 道题到章节`}
        width={420}
        footer={
          <>
            <Button onClick={() => setMoveOpen(false)}>取消</Button>
            <Button
              variant="primary"
              onClick={async () => {
                await batchUpdateQuestions(selIds, { chapterId: moveTarget || null });
                setMoveOpen(false);
                setSelected(new Set());
                toast('已移动', 'ok');
              }}
            >
              移动
            </Button>
          </>
        }
      >
        <Select value={moveTarget} onChange={(e) => setMoveTarget(e.target.value)}>
          <option value="">未分类</option>
          {flattenChapters(chapters).map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </Select>
      </Modal>
      <Modal open={chapterSheet} onClose={() => setChapterSheet(false)} title="按章节 / 标签筛选" width={420}>
        <ChapterTree
          bankId={bankId}
          chapters={chapters}
          counts={counts}
          selected={chapter}
          onSelect={(id) => {
            setChapter(id);
            setSelected(new Set());
            setShown(PAGE);
            setChapterSheet(false);
          }}
          total={units}
          unassigned={unassigned}
        />
        {tagCounts.length > 0 && (
          <div className="mt-5 border-t border-line pt-4">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">标签</div>
            <div className="flex flex-wrap gap-1.5">
              {tagCounts.slice(0, 40).map(([t, n]) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setTagFilter(tagFilter === t ? '' : t);
                    setChapterSheet(false);
                  }}
                  className={cx('rounded-full border px-2.5 py-1 text-xs', tagFilter === t ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted')}
                >
                  #{t} {n}
                </button>
              ))}
            </div>
          </div>
        )}
      </Modal>
      <Modal open={!!historyPaper} onClose={() => setHistoryPaper(null)} title={`历次成绩 · ${historyPaper?.name ?? ''}`}>
        <div className="space-y-2">
          {data.sessions
            .filter((s) => s.paperId === historyPaper?.id && s.status === 'finished')
            .sort((a, b) => a.round - b.round)
            .map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => navigate({ name: 'result', sessionId: s.id })}
                className="flex w-full items-center justify-between rounded-theme border border-line px-4 py-2.5 text-sm hover:bg-surface2"
              >
                <span>第 {s.round} 轮 · {new Date(s.finishedAt ?? s.startedAt).toLocaleString()}</span>
                <span className="font-semibold">
                  {s.result ? `${+s.result.score.toFixed(2)} / ${s.result.fullScore}` : '—'}
                </span>
              </button>
            ))}
          {!data.sessions.some((s) => s.paperId === historyPaper?.id && s.status === 'finished') && <div className="text-sm text-muted">还没有交卷记录</div>}
        </div>
      </Modal>
    </div>
  );
}

function FilesTab({
  bankId,
  bankName,
  files,
  questions,
  onPractice,
  onFilterQuestions,
}: {
  bankId: string;
  bankName: string;
  files: SourceFile[];
  questions: Question[];
  onPractice: (sf: SourceFile, kind: SessionKind) => void;
  onFilterQuestions: (sf: SourceFile) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);

  const quickAddFiles = async (fileList: FileList | File[]) => {
    const list = Array.from(fileList);
    if (!list.length) return;
    let addedFiles = 0;
    let addedQuestions = 0;
    const errors: string[] = [];

    try {
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        setBusyLabel(`正在解析并导入 (${i + 1}/${list.length})：${f.name}`);
        const entry = await parseUploadedFile(f);
        if (entry.error) {
          errors.push(`${f.name}：${entry.error}`);
          continue;
        }
        if (entry.kind === 'qbank') {
          if (entry.qbankFile) await importQBankZip(entry.qbankFile);
          else if (entry.qbankData) await mergeData(entry.qbankData);
          addedFiles++;
          continue;
        }
        if (!entry.items.length) {
          errors.push(`${f.name}：未识别到题目（请点“高级导入工作台”查看提取文本）`);
          continue;
        }
        const r = await importParsed(bankId, entry.items, {
          rootChapterName: entry.baseName,
          dedupe: true,
          autoTagFromAnalysis: true,
          sourceFile: { name: entry.fileName, format: entry.format, size: entry.size },
        });
        addedFiles++;
        addedQuestions += r.added;
      }
      if (addedFiles > 0) toast(`已向「${bankName}」追加 ${addedFiles} 个文件（共 ${addedQuestions} 题）`, 'ok');
      if (errors.length) toast(errors[0], 'bad');
    } finally {
      clearStagedMedia();
      setBusyLabel(null);
    }
  };

  const fmtSize = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / (1024 * 1024)).toFixed(2)} MB`);

  return (
    <div className="mx-auto w-full max-w-5xl flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:py-6">
      <div
        className="mb-5 flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-dashed border-line bg-surface/60 px-4 py-3 transition-colors hover:border-primary/50 hover:bg-surface"
        onClick={() => !busyLabel && inputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (!busyLabel && e.dataTransfer.files.length) quickAddFiles(e.dataTransfer.files);
        }}
      >
        <div className="flex items-center gap-2.5 text-sm">
          {busyLabel ? <Loader2 size={17} className="animate-spin text-primary" /> : <FileUp size={17} className="text-primary" />}
          <span className="font-medium text-fg">{busyLabel ?? '添加或拖入文件'}</span>
        </div>
        {!busyLabel && <span className="text-xs text-muted">选择文件</span>}
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          accept={SUPPORTED_FILE_ACCEPT}
          onChange={(e) => {
            if (e.target.files?.length) quickAddFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {files.length === 0 ? (
        <EmptyState icon={<FolderOpen size={32} />} title="暂无来源文件" />
      ) : (
        <div className="divide-y divide-line/60 border-y border-line/70">
          {files.map((sf) => {
            const liveCount = questions.filter((q) => q.sourceFileId === sf.id && q.type !== 'material').length;
            return (
              <div key={sf.id} className="flex flex-wrap items-center gap-3 py-3.5 transition-colors hover:bg-surface/60">
                <Badge className="shrink-0 uppercase">{sf.format}</Badge>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-fg" title={sf.name}>
                    {sf.name}
                  </div>
                  <div className="mt-0.5 text-xs text-muted tabular-nums">
                    {liveCount} 题 · {fmtSize(sf.size)} · {new Date(sf.importedAt).toLocaleDateString()}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button size="sm" variant="soft" onClick={() => onPractice(sf, 'practice')} disabled={!liveCount}>
                    练习
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onPractice(sf, 'memorize')} disabled={!liveCount}>
                    背题
                  </Button>
                  <Button size="sm" variant="ghost" className="hidden sm:inline-flex" onClick={() => onFilterQuestions(sf)}>
                    看题目
                  </Button>
                  <IconButton
                    title="移除该文件及其题目"
                    onClick={async () => {
                      const ok = await confirmDialog(
                        `移除文件「${sf.name}」？`,
                        `将同时删除该文件导入的 ${liveCount} 道题目（题库内的其他文件不受影响）。`,
                        { danger: true, okText: '移除文件与题目' },
                      );
                      if (ok) {
                        await deleteSourceFile(sf.id, true);
                        toast('已移除文件与对应题目');
                      }
                    }}
                  >
                    <Trash2 size={15} />
                  </IconButton>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function KnowledgeTab({
  bankId,
  bankName,
  questions,
  stats,
  onStart,
}: {
  bankId: string;
  bankName: string;
  questions: Question[];
  stats: Map<string, QuestionStat>;
  onStart: (ids: string[], title: string, kind: SessionKind) => void;
}) {
  const [kw, setKw] = useState('');
  const [sortBy, setSortBy] = useState<'weak' | 'freq' | 'wrong'>('weak');
  const [exporting, setExporting] = useState(false);

  const points = useMemo(() => computeKnowledgeDiagnostics(questions, stats), [questions, stats]);

  const structuredCount = useMemo(
    () =>
      questions.filter((q) => {
        if (q.type === 'material') return false;
        const p = parseAnalysisSections(q.analysis);
        return p.sections.some((s) => s.kind === 'mnemonic' || s.kind === 'pitfall');
      }).length,
    [questions],
  );

  const weakCount = useMemo(
    () => points.filter((p) => p.wrongBookCount > 0 || (p.accuracy !== null && p.accuracy < 0.6)).length,
    [points],
  );

  const sorted = useMemo(() => {
    const q = kw.trim().toLowerCase();
    const list = q ? points.filter((p) => p.name.toLowerCase().includes(q)) : points.slice();
    return list.sort((a, b) => {
      if (sortBy === 'freq') return b.questionCount - a.questionCount || b.wrongBookCount - a.wrongBookCount;
      if (sortBy === 'wrong') return b.wrongBookCount - a.wrongBookCount || (a.accuracy ?? 1) - (b.accuracy ?? 1);
      const scoreA = a.accuracy === null ? 0.65 : a.accuracy - a.wrongBookCount * 0.15;
      const scoreB = b.accuracy === null ? 0.65 : b.accuracy - b.wrongBookCount * 0.15;
      return scoreA - scoreB || b.questionCount - a.questionCount;
    });
  }, [points, kw, sortBy]);

  const allAnswerableIds = useMemo(() => questions.filter((q) => q.type !== 'material').map((q) => q.id), [questions]);

  const doExportCram = async () => {
    setExporting(true);
    try {
      const blob = await exportCramSheetMarkdown(bankId);
      const safe = bankName.replace(/[\\/:*?"<>|]/g, '_');
      const msg = await downloadBlob(blob, `${safe}-考前口诀速背清单.md`);
      triggerFeedback('ok');
      toast(msg, 'ok');
    } catch (e) {
      triggerFeedback('bad');
      toast('导出失败：' + (e as Error).message, 'bad');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-5xl flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:py-6">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-line/70 pb-5">
        <div className="flex items-baseline gap-7 tabular-nums">
          <div>
            <div className="text-xs text-muted">总考点</div>
            <div className="mt-0.5 text-2xl font-bold text-fg">{points.length}</div>
          </div>
          <div>
            <div className="text-xs text-muted">含口诀</div>
            <div className="mt-0.5 text-2xl font-bold text-primary">{structuredCount}</div>
          </div>
          <div>
            <div className="text-xs text-muted">薄弱项</div>
            <div className="mt-0.5 text-2xl font-bold text-bad">{weakCount}</div>
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={<Sparkles size={14} />}
            disabled={!allAnswerableIds.length}
            onClick={() => onStart(allAnswerableIds, `${bankName} · 口诀速背`, 'memorize')}
          >
            口诀速背
          </Button>
          <Button size="sm" icon={<Download size={14} />} disabled={!allAnswerableIds.length || exporting} onClick={doExportCram}>
            导出速背清单
          </Button>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-44 flex-1 sm:w-64 sm:flex-none">
          <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-muted" />
          <Input className="pl-8" placeholder="搜索考点名称" value={kw} onChange={(e) => setKw(e.target.value)} />
        </div>
        <Select className="w-36" value={sortBy} onChange={(e) => setSortBy(e.target.value as 'weak' | 'freq' | 'wrong')}>
          <option value="weak">薄弱优先</option>
          <option value="freq">高频优先</option>
          <option value="wrong">错题最多</option>
        </Select>
        <span className="text-xs text-muted tabular-nums">共 {sorted.length} 项</span>
      </div>

      {sorted.length === 0 ? (
        <EmptyState icon={<BarChart3 size={34} />} title={points.length ? '没有匹配考点' : '暂无考点数据'} />
      ) : (
        <div className="divide-y divide-line overflow-hidden rounded-theme border border-line/80 bg-surface">
          {sorted.map((p) => {
            const accPct = p.accuracy === null ? null : Math.round(p.accuracy * 100);
            const tone = accPct === null ? 'default' : accPct >= 80 ? 'ok' : accPct >= 60 ? 'warn' : 'bad';
            return (
              <div key={p.name} className="flex flex-wrap items-center gap-3 px-4 py-3 transition hover:bg-bg/70">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{p.name}</span>
                    <Badge tone={tone}>{accPct === null ? '未刷' : `${accPct}%`}</Badge>
                    {p.wrongBookCount > 0 && <Badge tone="bad">错 {p.wrongBookCount}</Badge>}
                  </div>
                  <div className="mt-1.5 flex items-center gap-3">
                    <div className="h-1.5 w-28 overflow-hidden rounded-full bg-surface2">
                      <div
                        className={cx('h-full rounded-full transition-all', tone === 'ok' ? 'bg-ok' : tone === 'bad' ? 'bg-bad' : tone === 'warn' ? 'bg-warn' : 'bg-primary')}
                        style={{ width: `${accPct ?? Math.round((p.doneCount / Math.max(1, p.questionCount)) * 100)}%` }}
                      />
                    </div>
                    <span className="text-xs text-muted tabular-nums">
                      {p.doneCount}/{p.questionCount} 题
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button size="sm" variant="soft" onClick={() => onStart(p.questionIds, `${bankName} · 考点：${p.name}`, 'practice')}>
                    专项
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onStart(p.questionIds, `${bankName} · 速背：${p.name}`, 'memorize')}>
                    速背
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PapersTab({
  papers,
  sessions,
  onStart,
  onEdit,
  onHistory,
  onPrint,
  onDelete,
  onCreate,
}: {
  papers: Paper[];
  sessions: import('../db/types').Session[];
  onStart: (p: Paper) => void;
  onEdit: (p: Paper) => void;
  onHistory: (p: Paper) => void;
  onPrint: (p: Paper) => void;
  onDelete: (p: Paper) => void;
  onCreate: () => void;
}) {
  if (!papers.length) {
    return (
      <EmptyState icon={<FileStack size={34} />} title="暂无套卷" action={<Button onClick={onCreate}>去选题</Button>} />
    );
  }
  return (
    <div className="grid gap-4 overflow-y-auto px-5 py-5 sm:grid-cols-2 sm:p-6 xl:grid-cols-3">
      {papers.map((p) => {
        const rounds = sessions.filter((s) => s.paperId === p.id && s.status === 'finished');
        const draft = sessions.find((s) => s.paperId === p.id && s.status === 'active');
        const full = +p.items.reduce((a, i) => a + i.score, 0).toFixed(2);
        const best = rounds.reduce((m, s) => Math.max(m, s.result?.score ?? 0), 0);
        const last = rounds.sort((a, b) => b.round - a.round)[0];
        return (
          <Card key={p.id} className="flex flex-col p-5">
            <div className="mb-1 font-semibold text-fg">{p.name}</div>
            <div className="mb-4 text-xs text-muted tabular-nums">
              {p.items.length} 题 · 满分 {full} · {p.durationMin ? `${p.durationMin} 分钟` : '不计时'}
              {p.grading && ' · 独立规则'}
            </div>
            <div className="mb-4 flex items-baseline gap-6 border-y border-line/60 py-3 tabular-nums">
              <div>
                <div className="text-[11px] text-muted">轮次</div>
                <div className="text-lg font-bold text-fg">{rounds.length}</div>
              </div>
              <div>
                <div className="text-[11px] text-muted">最近</div>
                <div className="text-lg font-bold text-fg">{last?.result ? +last.result.score.toFixed(1) : '—'}</div>
              </div>
              <div>
                <div className="text-[11px] text-muted">最高</div>
                <div className="text-lg font-bold text-primary">{rounds.length ? +best.toFixed(1) : '—'}</div>
              </div>
            </div>
            <div className="mt-auto flex gap-1.5">
              <Button variant="primary" size="sm" className="flex-1" onClick={() => onStart(p)}>
                {draft ? '继续作答（草稿）' : rounds.length ? `开始第 ${rounds.length + 1} 轮` : '开始模考'}
              </Button>
              <Button size="sm" onClick={() => onHistory(p)} disabled={!rounds.length}>
                成绩
              </Button>
              <IconButton title="打印 / 另存为 PDF" onClick={() => onPrint(p)}>
                <Printer size={15} />
              </IconButton>
              <IconButton title="编辑" onClick={() => onEdit(p)}>
                <Pencil size={15} />
              </IconButton>
              <IconButton title="删除" onClick={() => onDelete(p)}>
                <Trash2 size={15} />
              </IconButton>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
