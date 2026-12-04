import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookMarked,
  BookOpenText,
  CalendarClock,
  ChevronRight,
  Clock,
  Flame,
  FolderPlus,
  GraduationCap,
  LayoutGrid,
  List,
  Play,
  Search,
  Sparkles,
  Trash2,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import { db } from '../db/schema';
import { createBank, deleteSession } from '../db/repo';
import { startFilteredSession, startListSession } from '../db/sessionService';
import { computeStudyOverview, isReviewDue } from '../core/stats';
import { triggerFeedback } from '../core/feedback';
import { useUI } from '../store/ui';
import { Badge, Button, EmptyState, IconButton, confirmDialog, cx, promptDialog, toast } from '../components/ui';
import { ProgressAnalyticsCard } from '../components/ProgressChart';
import { PracticeSetup } from '../components/PracticeSetup';
import { parseQuestionText } from '../core/textParser';
import { importParsed } from '../io/convert';
import { SAMPLE_BANK_NAME, SAMPLE_MARKDOWN } from '../data/sample';

const KIND_LABEL = { practice: '练习', memorize: '背题', exam: '模考' } as const;

export async function createSampleBank() {
  const bank = await createBank(SAMPLE_BANK_NAME, '涵盖单选、多选、判断、填空、简答、材料题，以及公式、代码高亮等功能演示。');
  const { items } = parseQuestionText(SAMPLE_MARKDOWN);
  await importParsed(bank.id, items, { dropFirstHeading: true });
  return bank;
}

export function HomePage() {
  const navigate = useUI((s) => s.navigate);
  const prefs = useUI((s) => s.prefs);
  const lastBackupAt = prefs.lastBackupAt;
  const [bankLayout, setBankLayout] = useState<'list' | 'grid'>('list');
  const [examBankId, setExamBankId] = useState<string | null>(null);

  const banks = useLiveQuery(() => db.banks.orderBy('updatedAt').reverse().toArray(), []);
  const summary = useLiveQuery(async () => {
    const [questions, stats, attempts, sessions] = await Promise.all([
      db.questions.toArray(),
      db.stats.toArray(),
      db.attempts.toArray(),
      db.sessions.toArray(),
    ]);
    const nowMs = Date.now();
    const m = new Map<string, { count: number; done: number; total: number; correct: number; wrong: number; due: number }>();
    const liveQIds = new Set<string>();
    for (const q of questions) {
      if (q.type === 'material') continue;
      liveQIds.add(q.id);
      const e = m.get(q.bankId) ?? { count: 0, done: 0, total: 0, correct: 0, wrong: 0, due: 0 };
      e.count++;
      m.set(q.bankId, e);
    }
    const liveStats = stats.filter((s) => liveQIds.has(s.questionId));
    for (const s of liveStats) {
      const e = m.get(s.bankId);
      if (!e) continue;
      if (s.total > 0) e.done++;
      e.total += s.total;
      e.correct += s.correct;
      if (s.inWrongBook) e.wrong++;
      if (isReviewDue(s, nowMs)) e.due++;
    }
    return {
      byBank: m,
      attempts,
      sessions,
      overview: computeStudyOverview(attempts, liveStats, nowMs),
      totalAttempts: attempts.length,
      dueStats: liveStats.filter((s) => isReviewDue(s, nowMs)).sort((a, b) => (a.nextReviewAt ?? 0) - (b.nextReviewAt ?? 0)),
    };
  }, []);
  const active = useLiveQuery(() => db.sessions.where('status').equals('active').reverse().sortBy('updatedAt'), []) ?? [];

  const newBank = async () => {
    const name = await promptDialog('新建题库');
    if (!name) return;
    const b = await createBank(name);
    navigate({ name: 'bank', bankId: b.id });
  };

  const startDueReview = async () => {
    const due = summary?.dueStats ?? [];
    if (!due.length) return;
    const counts = new Map<string, number>();
    for (const s of due) counts.set(s.bankId, (counts.get(s.bankId) ?? 0) + 1);
    const [topBankId] = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0];
    const ids = due.filter((s) => s.bankId === topBankId).map((s) => s.questionId);
    const bankName = banks?.find((b) => b.id === topBankId)?.name ?? '题库';
    if (counts.size > 1) toast(`已优先开始「${bankName}」的 ${ids.length} 道到期题`);
    const session = await startListSession(topBankId, ids, `${bankName} · 到期复习`, prefs.shuffleOptions, 'practice');
    if (session) navigate({ name: 'session', sessionId: session.id });
  };

  const quickStartBank = async (bankId: string, bankName: string, kind: 'practice' | 'memorize') => {
    const s = await startFilteredSession(
      bankId,
      kind,
      { chapterIds: null, tags: [], types: [], order: prefs.defaultOrder, limit: 0 },
      { title: `${bankName} · ${kind === 'memorize' ? '背题' : '练习'}`, shuffleOptions: prefs.shuffleOptions },
    );
    if (!s) return toast('该题库暂无可作答题目', 'bad');
    navigate({ name: 'session', sessionId: s.id });
  };

  const overview = summary?.overview;
  const totalAttempts = summary?.totalAttempts ?? 0;
  const hasTrendData = !!(summary && (summary.attempts.length > 0 || summary.sessions.some((s) => s.kind === 'exam' && s.status === 'finished')));
  const backupDue = totalAttempts > 0 && Date.now() - lastBackupAt > 7 * 86400_000;
  const todayCount = overview?.todayCount ?? 0;
  const todayGoal = 30;
  const todayPct = Math.min(100, Math.round((todayCount / todayGoal) * 100));
  const todayAcc = overview && overview.todayCount > 0 ? Math.round((overview.todayCorrect / overview.todayCount) * 100) : null;
  const maxDayCount = Math.max(1, ...(overview?.last7Days.map((d) => d.count) ?? [1]));

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-8 sm:py-8">
      {/* 顶部克制标题栏 */}
      <div className="mb-6 flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-3">
          <h1 className="text-xl font-bold tracking-tight text-fg sm:text-2xl">学习主页</h1>
          {(overview?.streakDays ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-muted tabular-nums">
              <Flame size={13} className="text-primary" /> 连续 {overview?.streakDays} 天
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('open-command-search'))}
          className="inline-flex h-8.5 items-center gap-1.5 rounded-full bg-surface px-3 text-xs font-medium text-muted ring-1 ring-line/80 active:opacity-80 md:hidden"
        >
          <Search size={13} /> 搜题
        </button>
      </div>

      {/* 无边框大字号数据带 + 单色 7 天小柱条（以排版层次替代彩色大卡片） */}
      <div className={cx('mb-8 grid gap-6', hasTrendData && 'xl:grid-cols-[1.1fr_1fr] xl:items-start')}>
        <section className="border-b border-line/80 pb-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap items-baseline gap-x-8 gap-y-3 tabular-nums">
              <div>
                <div className="text-xs text-muted">今日已刷</div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-3xl font-bold tracking-tight text-fg">{todayCount}</span>
                  <span className="text-xs text-muted">/ {todayGoal} 题</span>
                </div>
              </div>
              <div>
                <div className="text-xs text-muted">今日正确率</div>
                <div className="mt-1 text-3xl font-bold tracking-tight text-fg">{todayAcc === null ? '—' : `${todayAcc}%`}</div>
              </div>
              <div>
                <div className="text-xs text-muted">待复习</div>
                {overview && overview.dueCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      triggerFeedback('tap');
                      startDueReview();
                    }}
                    className="mt-1 inline-flex items-baseline gap-1 text-3xl font-bold tracking-tight text-primary hover:underline"
                  >
                    {overview.dueCount}
                    <span className="text-xs font-medium">题</span>
                  </button>
                ) : (
                  <div className="mt-1 text-3xl font-bold tracking-tight text-muted">0</div>
                )}
              </div>
            </div>

            {overview && (
              <div className="flex items-end gap-1.5">
                {overview.last7Days.map((d) => {
                  const h = d.count === 0 ? 5 : Math.max(10, Math.round((d.count / maxDayCount) * 34));
                  const isToday = d.label === '今';
                  return (
                    <div key={d.date} title={`${d.date}：${d.count} 题`} className="flex flex-col items-center gap-1">
                      <span
                        className={cx('w-2 rounded-full transition-all', d.count === 0 ? 'bg-line' : isToday ? 'bg-primary' : 'bg-primary/40')}
                        style={{ height: h }}
                      />
                      <span className={cx('text-[10px] leading-none', isToday ? 'font-semibold text-fg' : 'text-muted')}>{d.label}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="mt-4 h-1 w-full overflow-hidden rounded-full bg-surface2">
            <div className="h-full rounded-full bg-primary transition-all duration-500 ease-out" style={{ width: `${todayPct}%` }} />
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {overview && overview.dueCount > 0 ? (
              <Button variant="primary" size="sm" icon={<CalendarClock size={14} />} onClick={startDueReview}>
                开始复习（{overview.dueCount}）
              </Button>
            ) : active.length > 0 ? (
              <Button variant="primary" size="sm" icon={<Play size={14} />} onClick={() => navigate({ name: 'session', sessionId: active[0].id })}>
                继续上次进度
              </Button>
            ) : (
              <Button variant="primary" size="sm" icon={<FolderPlus size={14} />} onClick={newBank}>
                新建题库
              </Button>
            )}
            <Button size="sm" variant="secondary" icon={<Upload size={14} />} onClick={() => navigate({ name: 'io' })}>
              导入题库
            </Button>
          </div>
        </section>

        {summary && <ProgressAnalyticsCard attempts={summary.attempts} sessions={summary.sessions} className="mb-0" />}
      </div>

      {backupDue && (
        <div className="mb-6 flex items-center gap-2.5 border-l-2 border-warn bg-surface px-3.5 py-2 text-xs text-muted sm:text-sm">
          <TriangleAlert size={14} className="shrink-0 text-warn" />
          <span className="flex-1 text-fg">{lastBackupAt ? '已超 7 天未备份' : '尚未备份数据'}</span>
          <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'io' })}>
            去备份
          </Button>
        </div>
      )}

      {/* 进行中：轻量分隔列表 */}
      {active.length > 0 && (
        <section className="mb-8">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
            <Clock size={13} /> 进行中
          </div>
          <div className="divide-y divide-line/60 border-y border-line/70">
            {active.slice(0, 4).map((s) => {
              const answered = Object.keys(s.answers).filter((k) => (s.answers[k] ?? []).some((v) => v.trim() !== '')).length;
              const curPos = s.questionIds.length ? Math.min(s.current + 1, s.questionIds.length) : 0;
              const pct = s.questionIds.length ? Math.min(100, Math.round((curPos / s.questionIds.length) * 100)) : 0;
              return (
                <div
                  key={s.id}
                  onClick={() => navigate({ name: 'session', sessionId: s.id })}
                  className="flex cursor-pointer items-center gap-3 py-3 transition-colors hover:bg-surface/60"
                >
                  <Badge tone={s.kind === 'exam' ? 'warn' : 'primary'}>{KIND_LABEL[s.kind]}</Badge>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-fg">{s.title}</div>
                    <div className="mt-1 flex items-center gap-2.5">
                      <div className="h-1 w-24 overflow-hidden rounded-full bg-surface2 sm:w-36">
                        <div className="h-full rounded-full bg-primary transition-all duration-500 ease-out" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-[11px] text-muted tabular-nums">
                        {curPos}/{s.questionIds.length} · 已答 {answered}
                      </span>
                    </div>
                  </div>
                  <IconButton
                    title="放弃进度"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const ok = await confirmDialog('放弃进行中的进度？', `将移除「${s.title}」的草稿记录，已提交的练习记录仍会保留。`, { danger: true, okText: '放弃' });
                      if (!ok) return;
                      await deleteSession(s.id);
                      triggerFeedback('tap');
                      toast('已移除');
                    }}
                  >
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 我的题库：默认清爽分组清单，可切紧凑网格，统一单主色 */}
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold tracking-wide text-muted">我的题库（{banks?.length ?? 0}）</h2>
        <div className="flex items-center gap-1.5">
          {banks && banks.length > 0 && (
            <div className="flex gap-0.5 rounded-lg bg-surface2 p-0.5">
              <button
                type="button"
                title="清单视图"
                onClick={() => setBankLayout('list')}
                className={cx('rounded-md p-1.5 transition-colors', bankLayout === 'list' ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg')}
              >
                <List size={13} />
              </button>
              <button
                type="button"
                title="网格视图"
                onClick={() => setBankLayout('grid')}
                className={cx('rounded-md p-1.5 transition-colors', bankLayout === 'grid' ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg')}
              >
                <LayoutGrid size={13} />
              </button>
            </div>
          )}
          <Button size="sm" variant="ghost" icon={<FolderPlus size={14} />} onClick={newBank}>
            新建
          </Button>
        </div>
      </div>

      {banks === undefined ? (
        <div className="divide-y divide-line/60 border-y border-line/70">
          {[0, 1].map((i) => (
            <div key={i} className="py-4">
              <div className="h-4 w-1/3 rounded bg-surface2" />
              <div className="mt-2 h-3 w-1/2 rounded bg-surface2/70" />
            </div>
          ))}
        </div>
      ) : banks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line bg-surface/60 p-6">
          <EmptyState
            icon={<BookMarked size={32} className="text-muted/70" />}
            title="还没有题库"
            action={
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                <Button
                  icon={<Sparkles size={15} />}
                  onClick={async () => {
                    const b = await createSampleBank();
                    toast('示例题库已创建', 'ok');
                    navigate({ name: 'bank', bankId: b.id });
                  }}
                >
                  创建示例题库
                </Button>
                <Button variant="primary" onClick={() => navigate({ name: 'io' })}>
                  导入题库
                </Button>
              </div>
            }
          />
        </div>
      ) : bankLayout === 'list' ? (
        <div className="divide-y divide-line/60 border-y border-line/70">
          {banks.map((b) => {
            const s = summary?.byBank.get(b.id) ?? { count: 0, done: 0, total: 0, correct: 0, wrong: 0, due: 0 };
            const progress = s.count ? Math.round((s.done / s.count) * 100) : 0;
            const acc = s.total ? Math.round((s.correct / s.total) * 100) : null;
            return (
              <div
                key={b.id}
                onClick={() => navigate({ name: 'bank', bankId: b.id })}
                className="group flex cursor-pointer items-center gap-3.5 py-3.5 transition-colors hover:bg-surface/70"
              >
                <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
                  <svg className="h-11 w-11 -rotate-90" viewBox="0 0 44 44">
                    <circle cx="22" cy="22" r="18" fill="none" stroke="var(--line)" strokeWidth="2.6" />
                    <circle
                      cx="22"
                      cy="22"
                      r="18"
                      fill="none"
                      stroke="var(--primary)"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                      strokeDasharray={`${(progress / 100) * 113.1} 113.1`}
                    />
                  </svg>
                  <span className={cx('absolute leading-none font-semibold tabular-nums', progress >= 100 ? 'text-[9.5px] tracking-tighter text-primary' : 'text-[10px] text-muted')}>
                    {progress}%
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[15px] font-semibold text-fg transition-colors group-hover:text-primary">{b.name}</span>
                    {s.wrong > 0 && <Badge tone="bad">错 {s.wrong}</Badge>}
                    {s.due > 0 && <Badge tone="ok">复 {s.due}</Badge>}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted tabular-nums">
                    <span>
                      {s.done}/{s.count} 题
                    </span>
                    <span>正确率 {acc === null ? '—' : `${acc}%`}</span>
                    {b.description && <span className="hidden truncate sm:inline">{b.description}</span>}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="soft" disabled={!s.count} onClick={() => quickStartBank(b.id, b.name, 'practice')}>
                    练习
                  </Button>
                  <Button size="sm" variant="ghost" className="hidden sm:inline-flex" disabled={!s.count} onClick={() => quickStartBank(b.id, b.name, 'memorize')}>
                    背题
                  </Button>
                  <Button size="sm" variant="ghost" className="hidden sm:inline-flex" disabled={!s.count} onClick={() => setExamBankId(b.id)}>
                    模考
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {banks.map((b) => {
            const s = summary?.byBank.get(b.id) ?? { count: 0, done: 0, total: 0, correct: 0, wrong: 0, due: 0 };
            const progress = s.count ? Math.round((s.done / s.count) * 100) : 0;
            const acc = s.total ? Math.round((s.correct / s.total) * 100) : null;
            return (
              <div
                key={b.id}
                onClick={() => navigate({ name: 'bank', bankId: b.id })}
                className="group flex cursor-pointer flex-col rounded-xl border border-line/80 bg-surface p-4 transition-colors hover:border-primary/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="truncate text-[15px] font-semibold tracking-tight transition-colors group-hover:text-primary">{b.name}</h3>
                  <ChevronRight size={15} className="shrink-0 text-muted group-hover:text-primary" />
                </div>
                {b.description && <p className="mt-1 line-clamp-1 text-xs text-muted">{b.description}</p>}
                <div className="mt-3 h-1 overflow-hidden rounded-full bg-surface2">
                  <div className="h-full rounded-full bg-primary transition-all duration-500 ease-out" style={{ width: `${progress}%` }} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted tabular-nums">
                  <span>
                    {s.done}/{s.count} 题
                  </span>
                  <span>正确率 {acc === null ? '—' : `${acc}%`}</span>
                  {s.wrong > 0 && <Badge tone="bad">错 {s.wrong}</Badge>}
                  {s.due > 0 && <Badge tone="ok">复 {s.due}</Badge>}
                </div>
                <div className="mt-auto flex items-center gap-1.5 pt-3" onClick={(e) => e.stopPropagation()}>
                  <Button
                    size="sm"
                    variant="soft"
                    className="flex-1"
                    icon={<Play size={13} />}
                    disabled={!s.count}
                    onClick={() => quickStartBank(b.id, b.name, 'practice')}
                  >
                    练习
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<BookOpenText size={13} />}
                    disabled={!s.count}
                    onClick={() => quickStartBank(b.id, b.name, 'memorize')}
                  >
                    背题
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<GraduationCap size={13} />}
                    disabled={!s.count}
                    onClick={() => setExamBankId(b.id)}
                  >
                    模考
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {examBankId && (
        <PracticeSetup open={!!examBankId} onClose={() => setExamBankId(null)} bankId={examBankId} initialKind="exam" />
      )}
    </div>
  );
}
