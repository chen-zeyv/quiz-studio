import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { BookOpenText, ChevronDown, ChevronRight, CircleAlert, Play, Printer, Search, Star, StickyNote, X } from 'lucide-react';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type Question } from '../db/types';
import { getGrading, removeFromWrongBook, toggleStar } from '../db/repo';
import { startListSession } from '../db/sessionService';
import { triggerFeedback } from '../core/feedback';
import { useUI } from '../store/ui';
import { QuestionView } from '../components/QuestionView';
import { PrintModal } from '../components/PrintModal';
import { plainText } from './BankPage';
import { Badge, Button, EmptyState, IconButton, Input, Select, cx, toast } from '../components/ui';

const PAGE_SIZE = 50;

export function CollectionPage({ kind }: { kind: 'wrong' | 'starred' }) {
  const { navigate, prefs } = useUI();
  const [bankFilter, setBankFilter] = useState('');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [onlyNotes, setOnlyNotes] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [printOpen, setPrintOpen] = useState(false);

  const data = useLiveQuery(async () => {
    const stats = await (kind === 'wrong' ? db.stats.filter((s) => s.inWrongBook) : db.stats.filter((s) => s.starred || !!s.note)).toArray();
    const qs = (await db.questions.bulkGet(stats.map((s) => s.questionId))).filter((q): q is Question => !!q);
    const pids = Array.from(new Set(qs.map((q) => q.parentId).filter((x): x is string => !!x)));
    const parents = (await db.questions.bulkGet(pids)).filter((q): q is Question => !!q);
    const banks = await db.banks.toArray();
    const removeStreak = new Map<string, number>();
    for (const b of banks) removeStreak.set(b.id, (await getGrading(b.id)).wrongRemoveStreak);
    return {
      stats: new Map(stats.map((s) => [s.questionId, s])),
      questions: qs,
      parents: new Map(parents.map((p) => [p.id, p])),
      banks,
      removeStreak,
    };
  }, [kind]);

  const list = useMemo(() => {
    if (!data) return [];
    const kw = search.trim().toLowerCase();
    return data.questions
      .filter((q) => !bankFilter || q.bankId === bankFilter)
      .filter((q) => kind === 'wrong' || !onlyNotes || !!data.stats.get(q.id)?.note)
      .filter((q) => {
        if (!kw) return true;
        const note = data.stats.get(q.id)?.note ?? '';
        const hay = [q.stem, q.analysis, note, ...q.tags, ...q.options.map((o) => o.text)].join(' ').toLowerCase();
        return hay.includes(kw);
      })
      .sort((a, b) => (data.stats.get(b.id)?.lastAttemptAt ?? 0) - (data.stats.get(a.id)?.lastAttemptAt ?? 0));
  }, [data, bankFilter, onlyNotes, kind, search]);

  const start = async (memorize: boolean) => {
    if (!list.length) return;
    triggerFeedback('tap');
    const bankId = bankFilter || list[0].bankId;
    const ids = list.filter((q) => q.bankId === bankId).map((q) => q.id);
    const bank = data?.banks.find((b) => b.id === bankId);
    const title = `${bank?.name ?? ''} · ${kind === 'wrong' ? '错题本' : '收藏夹'}${memorize ? '背题' : '练习'}`;
    if (!bankFilter && new Set(list.map((q) => q.bankId)).size > 1) toast(`已开始「${bank?.name}」中的 ${ids.length} 题；可在上方切换题库`);
    const s = await startListSession(bankId, ids, title, prefs.shuffleOptions, memorize ? 'memorize' : 'practice');
    if (s) navigate({ name: 'session', sessionId: s.id });
  };

  const title = kind === 'wrong' ? '错题本' : '收藏与笔记';
  const banksWithItems = data ? data.banks.filter((b) => data.questions.some((q) => q.bankId === b.id)) : [];
  const visible = list.slice(0, shown);

  return (
    <div className="mx-auto max-w-5xl px-4 py-4 sm:px-8 sm:py-8">
      <div className="mb-5 space-y-3.5">
        {/* 差异化彩色状态横幅：错题本用暖红攻坚风，收藏夹用琥珀书签风 */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3.5 sm:px-5"
          style={{
            background:
              kind === 'wrong'
                ? 'linear-gradient(135deg, var(--bad-soft) 0%, var(--surface) 100%)'
                : 'linear-gradient(135deg, var(--warn-soft) 0%, var(--surface) 100%)',
            border: '1px solid var(--line)',
          }}
        >
          <div className="flex items-center gap-3">
            <span
              className={cx(
                'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
                kind === 'wrong' ? 'bg-bad text-white' : 'bg-warn text-white',
              )}
            >
              {kind === 'wrong' ? <CircleAlert size={19} /> : <Star size={19} />}
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold sm:text-xl">{title}</h1>
                <Badge tone={kind === 'wrong' ? 'bad' : 'warn'}>{list.length} 题</Badge>
              </div>
              <div className="text-xs text-muted">
                {kind === 'wrong' ? `${banksWithItems.length} 个题库待攻克` : `${list.filter((q) => !!data?.stats.get(q.id)?.note).length} 条附笔记`}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {expanded.size > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setExpanded(new Set())}>
                全部收起
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={<Printer size={15} />} onClick={() => setPrintOpen(true)} disabled={!list.length}>
              打印<span className="hidden sm:inline"> / PDF</span>
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[150px] flex-1 sm:w-56 sm:flex-none">
            <Search size={15} className="pointer-events-none absolute left-3 top-3 text-muted sm:top-2.5" />
            <Input
              className="pl-8.5"
              placeholder={kind === 'wrong' ? '搜错题 / 考点…' : '搜收藏 / 笔记…'}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setShown(PAGE_SIZE);
              }}
            />
          </div>
          <Select
            className="min-w-[110px] flex-1 sm:w-44 sm:flex-none"
            value={bankFilter}
            onChange={(e) => {
              setBankFilter(e.target.value);
              setShown(PAGE_SIZE);
            }}
          >
            <option value="">全部题库</option>
            {banksWithItems.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
          {kind === 'starred' && (
            <Button size="sm" className="h-10.5 sm:h-9" variant={onlyNotes ? 'soft' : 'secondary'} icon={<StickyNote size={14} />} onClick={() => setOnlyNotes((v) => !v)}>
              仅笔记
            </Button>
          )}
          <div className="grid w-full grid-cols-2 gap-2 sm:ml-auto sm:flex sm:w-auto">
            <Button size="sm" variant="soft" className="h-9.5 sm:h-9" icon={<BookOpenText size={14} />} onClick={() => start(true)} disabled={!list.length}>
              背题
            </Button>
            <Button size="sm" variant="primary" className="h-9.5 sm:h-9" icon={<Play size={14} />} onClick={() => start(false)} disabled={!list.length}>
              练习（{bankFilter ? list.length : list.filter((q) => q.bankId === list[0]?.bankId).length}）
            </Button>
          </div>
        </div>
      </div>

      {!data ? (
        <div className="space-y-2.5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 rounded-2xl border border-line/70 bg-surface p-4">
              <div className="h-3.5 w-3/4 rounded bg-surface2" />
              <div className="mt-3 h-3 w-1/3 rounded bg-surface2/80" />
            </div>
          ))}
        </div>
      ) : list.length === 0 ? (
        <div className="rounded-theme bg-bg/60">
          <EmptyState
            icon={kind === 'wrong' ? <CircleAlert size={34} /> : <Star size={34} />}
            title={search.trim() ? '没有匹配的题目' : kind === 'wrong' ? '暂无错题' : '暂无收藏'}
          />
        </div>
      ) : (
        <>
          <div className="divide-y divide-line/70 overflow-hidden rounded-2xl border border-line/70 bg-surface shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            {visible.map((q) => {
              const st = data.stats.get(q.id)!;
              const open = expanded.has(q.id);
              const bank = data.banks.find((b) => b.id === q.bankId);
              const need = data.removeStreak.get(q.bankId) ?? 3;
              return (
                <div key={q.id}>
                  <div
                    className="flex cursor-pointer items-start gap-3 px-4 py-3.5 transition-colors hover:bg-bg/70 active:bg-surface2/60"
                    onClick={() => {
                      triggerFeedback('tap');
                      setExpanded((s) => {
                        const n = new Set(s);
                        if (n.has(q.id)) n.delete(q.id);
                        else n.add(q.id);
                        return n;
                      });
                    }}
                  >
                    <span className="mt-0.5 text-muted">{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</span>
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-2 text-sm leading-relaxed">{plainText(q.stem, 160)}</div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted tabular-nums">
                        <Badge>{QUESTION_TYPE_LABEL[q.type]}</Badge>
                        {!bankFilter && <span>{bank?.name}</span>}
                        <span>
                          作答 {st.total} 次 · 错 {st.total - st.correct} 次
                        </span>
                        {kind === 'wrong' && (
                          <span className="font-medium text-primary">
                            连对 {st.streak}/{need}
                          </span>
                        )}
                        {st.note && (
                          <span className="flex items-center gap-1">
                            <StickyNote size={12} /> {st.note.slice(0, 30)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex gap-0.5" onClick={(e) => e.stopPropagation()}>
                      <IconButton
                        title={st.starred ? '取消收藏' : '收藏'}
                        onClick={async () => {
                          triggerFeedback('tap');
                          await toggleStar(q.id, q.bankId);
                          toast(st.starred ? '已取消收藏' : '已加入收藏', st.starred ? 'default' : 'ok');
                        }}
                      >
                        <Star size={16} className={st.starred ? 'fill-warn text-warn' : ''} />
                      </IconButton>
                      {kind === 'wrong' && (
                        <IconButton
                          title="手动移出错题本"
                          onClick={async () => {
                            triggerFeedback('tap');
                            await removeFromWrongBook(q.id, q.bankId);
                            toast('已移出错题本', 'ok');
                          }}
                        >
                          <X size={16} />
                        </IconButton>
                      )}
                    </div>
                  </div>
                  {open && (
                    <div className="border-t border-line/70 bg-bg/40 px-5 py-5 sm:px-6">
                      <QuestionView question={q} parent={q.parentId ? data.parents.get(q.parentId) : null} response={[]} reveal disabled fontSize={prefs.fontSize} />
                      {st.note && (
                        <div className="mt-4 rounded-theme border-l-[3px] border-l-warn bg-warn-soft/50 px-4 py-3 text-sm">
                          <div className="mb-1 text-xs font-semibold text-warn">我的笔记</div>
                          <div className="whitespace-pre-wrap">{st.note}</div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {list.length > shown && (
            <div className="py-4 text-center">
              <Button onClick={() => setShown((n) => n + PAGE_SIZE)}>加载更多（剩余 {list.length - shown} 题）</Button>
            </div>
          )}
        </>
      )}
      <PrintModal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title={bankFilter ? `${data?.banks.find((b) => b.id === bankFilter)?.name ?? ''} · ${title}` : title}
        questions={list}
        parents={data?.parents}
      />
    </div>
  );
}
