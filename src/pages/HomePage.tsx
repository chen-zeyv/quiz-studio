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
import { parseQuestionText } from '../core/textParser';
import { importParsed } from '../io/convert';
import { SAMPLE_BANK_NAME, SAMPLE_MARKDOWN } from '../data/sample';

const KIND_LABEL = { practice: '练习', memorize: '背题', exam: '模考' } as const;

/** 为每个题库分配稳定且克制的专属主题色，打破千篇一律的白框单调感 */
const BANK_PALETTES = [
  { accent: '#3b5bdb', soft: 'rgba(59,91,219,0.10)', bar: 'bg-[#3b5bdb]' },
  { accent: '#0f9d58', soft: 'rgba(15,157,88,0.10)', bar: 'bg-[#0f9d58]' },
  { accent: '#d97706', soft: 'rgba(217,119,6,0.11)', bar: 'bg-[#d97706]' },
  { accent: '#7c3aed', soft: 'rgba(124,58,237,0.10)', bar: 'bg-[#7c3aed]' },
  { accent: '#0891b2', soft: 'rgba(8,145,178,0.10)', bar: 'bg-[#0891b2]' },
  { accent: '#e11d48', soft: 'rgba(225,29,72,0.10)', bar: 'bg-[#e11d48]' },
];

function bankPalette(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return BANK_PALETTES[h % BANK_PALETTES.length];
}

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
  const [bankLayout, setBankLayout] = useState<'grid' | 'list'>('grid');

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
    for (const q of questions) {
      if (q.type === 'material') continue;
      const e = m.get(q.bankId) ?? { count: 0, done: 0, total: 0, correct: 0, wrong: 0, due: 0 };
      e.count++;
      m.set(q.bankId, e);
    }
    for (const s of stats) {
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
      overview: computeStudyOverview(attempts, stats, nowMs),
      totalAttempts: attempts.length,
      dueStats: stats.filter((s) => isReviewDue(s, nowMs)).sort((a, b) => (a.nextReviewAt ?? 0) - (b.nextReviewAt ?? 0)),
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
  const todayRingPct = Math.min(100, Math.round((todayCount / todayGoal) * 100));
  const todayAcc = overview && overview.todayCount > 0 ? Math.round((overview.todayCorrect / overview.todayCount) * 100) : null;
  const maxDayCount = Math.max(1, ...(overview?.last7Days.map((d) => d.count) ?? [1]));

  return (
    <div className="mx-auto max-w-6xl px-4 py-4 sm:px-8 sm:py-8">
      {/* 顶部极简导航头 */}
      <div className="mb-4 flex items-center justify-between gap-2 sm:mb-6">
        <div className="flex items-center gap-2.5">
          <h1 className="text-xl font-bold tracking-tight text-fg sm:text-2xl">学习主页</h1>
          {(overview?.streakDays ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-semibold text-warn tabular-nums">
              <Flame size={12} /> {overview?.streakDays} 天连学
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

      {/* 主视觉学习驾驶舱：深邃主色渐变 Banner + 环形今日表盘 + 7 天迷你柱状图 */}
      <div className={cx('mb-7 grid gap-5', hasTrendData && 'xl:grid-cols-[1.15fr_1fr] xl:items-stretch')}>
        <section
          className="relative flex flex-col justify-between overflow-hidden rounded-3xl p-5 text-white shadow-sm sm:p-6"
          style={{
            background: 'linear-gradient(135deg, var(--primary) 0%, color-mix(in srgb, var(--primary) 72%, #0f172a) 100%)',
          }}
        >
          {/* 柔和几何光斑装饰 */}
          <div className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full bg-white/10 blur-2xl" />
          <div className="pointer-events-none absolute -bottom-14 left-1/3 h-36 w-36 rounded-full bg-black/10 blur-2xl" />

          <div className="relative flex items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              {/* 今日目标环形仪表 */}
              <div className="relative flex h-16 w-16 shrink-0 items-center justify-center sm:h-18 sm:w-18">
                <svg className="h-full w-full -rotate-90" viewBox="0 0 64 64">
                  <circle cx="32" cy="32" r="26" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="5.5" />
                  <circle
                    cx="32"
                    cy="32"
                    r="26"
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth="5.5"
                    strokeLinecap="round"
                    className="transition-all duration-500 ease-out"
                    strokeDasharray={`${(todayRingPct / 100) * 163.36} 163.36`}
                  />
                </svg>
                <div className="absolute text-center tabular-nums">
                  <div className="text-lg font-bold leading-none">{todayCount}</div>
                  <div className="mt-0.5 text-[10px] opacity-75">今日</div>
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-white/75">今日进度 · 目标 {todayGoal} 题</div>
                <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-2xl font-bold tracking-tight tabular-nums sm:text-3xl">
                    {todayAcc !== null ? `${todayAcc}%` : `${todayCount} 题`}
                  </span>
                  {todayAcc !== null && <span className="text-xs text-white/80">今日正确率</span>}
                </div>
                {(overview?.dueCount ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerFeedback('tap');
                      startDueReview();
                    }}
                    className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-white/18 px-2.5 py-0.5 text-xs font-medium text-white transition-colors hover:bg-white/26"
                  >
                    <CalendarClock size={12} /> 待复习 {overview?.dueCount} 题
                  </button>
                )}
              </div>
            </div>

            {/* 7 天柱状节奏图（高辨识度视觉元素） */}
            {overview && (
              <div className="hidden items-end gap-1.5 sm:flex">
                {overview.last7Days.map((d) => {
                  const h = d.count === 0 ? 6 : Math.max(12, Math.round((d.count / maxDayCount) * 44));
                  return (
                    <div key={d.date} title={`${d.date}：${d.count} 题`} className="flex flex-col items-center gap-1">
                      <span
                        className={cx('w-2.5 rounded-full transition-all', d.count > 0 ? 'bg-white' : 'bg-white/25')}
                        style={{ height: h }}
                      />
                      <span className={cx('text-[10px] leading-none', d.label === '今' ? 'font-bold text-white' : 'text-white/65')}>
                        {d.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="relative mt-5 flex items-center gap-2.5">
            {overview && overview.dueCount > 0 ? (
              <button
                type="button"
                onClick={startDueReview}
                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-white px-4 text-sm font-semibold text-fg shadow-xs transition-opacity active:opacity-85 sm:flex-none"
              >
                <Sparkles size={15} className="text-primary" /> 开始复习（{overview.dueCount}）
              </button>
            ) : active.length > 0 ? (
              <button
                type="button"
                onClick={() => navigate({ name: 'session', sessionId: active[0].id })}
                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-white px-4 text-sm font-semibold text-fg shadow-xs transition-opacity active:opacity-85 sm:flex-none"
              >
                <Play size={15} className="text-primary" /> 继续上次进度
              </button>
            ) : (
              <button
                type="button"
                onClick={newBank}
                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-white px-4 text-sm font-semibold text-fg shadow-xs transition-opacity active:opacity-85 sm:flex-none"
              >
                <FolderPlus size={15} className="text-primary" /> 新建题库
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate({ name: 'io' })}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-white/16 px-4 text-sm font-medium text-white backdrop-blur-xs transition-colors hover:bg-white/24"
            >
              <Upload size={15} /> 导入
            </button>
          </div>
        </section>

        {summary && <ProgressAnalyticsCard attempts={summary.attempts} sessions={summary.sessions} className="mb-0" />}
      </div>

      {backupDue && (
        <div className="mb-6 flex items-center gap-2.5 rounded-2xl bg-warn-soft/80 px-4 py-2.5 text-xs sm:text-sm">
          <TriangleAlert size={15} className="shrink-0 text-warn" />
          <span className="flex-1 text-fg">{lastBackupAt ? '已超 7 天未备份' : '尚未备份数据'}</span>
          <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'io' })}>
            去备份
          </Button>
        </div>
      )}

      {/* 进行中：紧凑分组清单 */}
      {active.length > 0 && (
        <section className="mb-7">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted">
            <Clock size={13} /> 进行中
          </div>
          <div className="divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
            {active.slice(0, 4).map((s) => {
              const answered = Object.keys(s.answers).filter((k) => (s.answers[k] ?? []).length).length;
              const pct = s.questionIds.length ? Math.round(((s.current + 1) / s.questionIds.length) * 100) : 0;
              return (
                <div
                  key={s.id}
                  onClick={() => navigate({ name: 'session', sessionId: s.id })}
                  className="flex cursor-pointer items-center gap-3 px-4 py-3 transition-colors hover:bg-bg/60 active:bg-surface2/50"
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">
                    <Play size={14} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <Badge tone={s.kind === 'exam' ? 'warn' : 'primary'}>{KIND_LABEL[s.kind]}</Badge>
                      <span className="truncate text-sm font-medium">{s.title}</span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface2">
                        <div className="h-full rounded-full bg-primary transition-all duration-500 ease-out" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-[11px] text-muted tabular-nums">
                        {s.current + 1}/{s.questionIds.length} · 已答 {answered}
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

      {/* 我的题库：专属主题色标 + 网格 / 清单视图切换 */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-muted">我的题库（{banks?.length ?? 0}）</h2>
        <div className="flex items-center gap-1.5">
          {banks && banks.length > 0 && (
            <div className="flex gap-0.5 rounded-lg bg-surface2 p-0.5">
              <button
                type="button"
                title="网格视图"
                onClick={() => setBankLayout('grid')}
                className={cx('rounded-md p-1.5 transition-colors', bankLayout === 'grid' ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg')}
              >
                <LayoutGrid size={13} />
              </button>
              <button
                type="button"
                title="清单视图"
                onClick={() => setBankLayout('list')}
                className={cx('rounded-md p-1.5 transition-colors', bankLayout === 'list' ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg')}
              >
                <List size={13} />
              </button>
            </div>
          )}
          <Button size="sm" variant="ghost" icon={<FolderPlus size={14} />} onClick={newBank}>
            新建
          </Button>
        </div>
      </div>

      {banks === undefined ? (
        <div className="grid gap-3.5 sm:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="h-32 rounded-2xl bg-surface p-5 ring-1 ring-line/60">
              <div className="h-4 w-1/2 rounded bg-surface2" />
              <div className="mt-3 h-3 w-2/3 rounded bg-surface2/80" />
              <div className="mt-7 h-7 w-full rounded-theme bg-surface2/70" />
            </div>
          ))}
        </div>
      ) : banks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line bg-surface p-6">
          <EmptyState
            icon={<BookMarked size={36} className="text-muted/70" />}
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
        <div className="divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
          {banks.map((b) => {
            const s = summary?.byBank.get(b.id) ?? { count: 0, done: 0, total: 0, correct: 0, wrong: 0, due: 0 };
            const progress = s.count ? Math.round((s.done / s.count) * 100) : 0;
            const acc = s.total ? Math.round((s.correct / s.total) * 100) : null;
            const pal = bankPalette(b.name);
            return (
              <div
                key={b.id}
                onClick={() => navigate({ name: 'bank', bankId: b.id })}
                className="flex cursor-pointer items-center gap-3.5 px-4 py-3.5 transition-colors hover:bg-bg/60 active:bg-surface2/50"
              >
                <span className={cx('h-9 w-1.5 shrink-0 rounded-full', pal.bar)} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[15px] font-semibold text-fg">{b.name}</span>
                    {s.wrong > 0 && <Badge tone="bad">错 {s.wrong}</Badge>}
                    {s.due > 0 && <Badge tone="ok">复 {s.due}</Badge>}
                  </div>
                  <div className="mt-1.5 flex items-center gap-3 text-xs text-muted tabular-nums">
                    <div className="h-1.5 w-20 overflow-hidden rounded-full bg-surface2">
                      <div className="h-full rounded-full" style={{ width: `${progress}%`, background: pal.accent }} />
                    </div>
                    <span>
                      {s.done}/{s.count} 题
                    </span>
                    <span>{acc === null ? '未刷' : `${acc}%`}</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                  <Button size="sm" variant="soft" disabled={!s.count} onClick={() => quickStartBank(b.id, b.name, 'practice')}>
                    练习
                  </Button>
                  <Button size="sm" variant="ghost" className="hidden sm:inline-flex" disabled={!s.count} onClick={() => quickStartBank(b.id, b.name, 'memorize')}>
                    背题
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {banks.map((b) => {
            const s = summary?.byBank.get(b.id) ?? { count: 0, done: 0, total: 0, correct: 0, wrong: 0, due: 0 };
            const progress = s.count ? Math.round((s.done / s.count) * 100) : 0;
            const acc = s.total ? Math.round((s.correct / s.total) * 100) : null;
            const pal = bankPalette(b.name);
            return (
              <div
                key={b.id}
                onClick={() => navigate({ name: 'bank', bankId: b.id })}
                className="group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-line/80 bg-surface transition-colors hover:border-primary/40 active:bg-surface2/40"
              >
                {/* 题库专属顶部色带 */}
                <div className={cx('h-1.5 w-full', pal.bar)} />
                <div className="flex flex-1 flex-col p-4 sm:p-5">
                  <div className="mb-3 flex items-start gap-3.5">
                    <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" style={{ background: pal.soft }}>
                      <svg className="h-9 w-9 -rotate-90" viewBox="0 0 36 36">
                        <circle cx="18" cy="18" r="14" fill="none" stroke="rgba(148,163,184,0.28)" strokeWidth="3" />
                        <circle
                          cx="18"
                          cy="18"
                          r="14"
                          fill="none"
                          stroke={pal.accent}
                          strokeWidth="3"
                          strokeLinecap="round"
                          className="transition-all duration-500 ease-out"
                          strokeDasharray={`${(progress / 100) * 87.96} 87.96`}
                        />
                      </svg>
                      <span className="absolute text-[10px] font-bold tabular-nums" style={{ color: pal.accent }}>
                        {progress}%
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="truncate text-[15px] font-semibold tracking-tight transition-colors group-hover:text-primary">{b.name}</h3>
                        <ChevronRight size={16} className="shrink-0 text-muted transition-colors group-hover:text-primary" />
                      </div>
                      {b.description && <p className="mt-0.5 line-clamp-1 text-xs text-muted">{b.description}</p>}
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted tabular-nums">
                        <span>
                          {s.done}/{s.count} 题
                        </span>
                        <span>正确率 {acc === null ? '—' : `${acc}%`}</span>
                        {s.wrong > 0 && <Badge tone="bad">错 {s.wrong}</Badge>}
                        {s.due > 0 && <Badge tone="ok">复 {s.due}</Badge>}
                      </div>
                    </div>
                  </div>

                  <div className="mt-auto flex items-center gap-2 border-t border-line/60 pt-3" onClick={(e) => e.stopPropagation()}>
                    <Button
                      size="sm"
                      variant="soft"
                      className="flex-1"
                      icon={<Play size={14} />}
                      disabled={!s.count}
                      onClick={() => quickStartBank(b.id, b.name, 'practice')}
                    >
                      练习
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<BookOpenText size={14} />}
                      disabled={!s.count}
                      onClick={() => quickStartBank(b.id, b.name, 'memorize')}
                    >
                      背题
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
