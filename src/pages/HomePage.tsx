import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookMarked,
  BookOpenText,
  CalendarClock,
  ChevronRight,
  Clock,
  Flame,
  FolderPlus,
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
import { useUI } from '../store/ui';
import { Badge, Button, EmptyState, IconButton, promptDialog, toast } from '../components/ui';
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
  const banks = useLiveQuery(() => db.banks.orderBy('updatedAt').reverse().toArray(), []);
  const summary = useLiveQuery(async () => {
    const [questions, stats, attempts] = await Promise.all([db.questions.toArray(), db.stats.toArray(), db.attempts.toArray()]);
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
      overview: computeStudyOverview(attempts, stats, nowMs),
      totalAttempts: attempts.length,
      dueStats: stats.filter((s) => isReviewDue(s, nowMs)).sort((a, b) => (a.nextReviewAt ?? 0) - (b.nextReviewAt ?? 0)),
    };
  }, []);
  const active = useLiveQuery(() => db.sessions.where('status').equals('active').reverse().sortBy('updatedAt'), []) ?? [];

  const newBank = async () => {
    const name = await promptDialog('新建题库', '', '例如：2027 考研政治、法考客观题、AWS 认证');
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
    const session = await startListSession(topBankId, ids, `${bankName} · 遗忘曲线到期复习`, prefs.shuffleOptions, 'practice');
    if (session) navigate({ name: 'session', sessionId: session.id });
  };

  const quickStartBank = async (bankId: string, bankName: string, kind: 'practice' | 'memorize') => {
    const s = await startFilteredSession(
      bankId,
      kind,
      { chapterIds: null, tags: [], types: [], order: prefs.defaultOrder, limit: 0 },
      { title: `${bankName} · ${kind === 'memorize' ? '口诀背题' : '快速练习'}`, shuffleOptions: prefs.shuffleOptions },
    );
    if (!s) return toast('该题库暂无可作答题目', 'bad');
    navigate({ name: 'session', sessionId: s.id });
  };

  const overview = summary?.overview;
  const totalAttempts = summary?.totalAttempts ?? 0;
  const backupDue = totalAttempts > 0 && Date.now() - lastBackupAt > 7 * 86400_000;
  const todayAcc = overview && overview.todayCount > 0 ? Math.round((overview.todayCorrect / overview.todayCount) * 100) : null;
  const hour = new Date().getHours();
  const greeting = hour < 6 ? '夜深了，注意休息' : hour < 12 ? '早安，开始今天的学习' : hour < 18 ? '下午好，保持刷题节奏' : '晚上好，来一次高效复盘';

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-8 sm:py-8">
      {/* 柔光低饱和学习头部面板（自然融入画布，不刺眼不突兀） */}
      <section className="hero-soft mb-7 rounded-2xl border border-line/90 p-5 shadow-2xs sm:p-6">
        <div className="flex flex-col justify-between gap-5 md:flex-row md:items-center">
          <div className="space-y-2">
            <div className="text-xs font-medium text-primary">{greeting}</div>
            <h1 className="text-2xl font-bold tracking-tight text-fg sm:text-[26px]">学习主页</h1>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-0.5 text-sm text-muted tabular-nums">
              <span className="flex items-center gap-1.5">
                <span>今日已刷</span>
                <b className="font-semibold text-fg">{overview?.todayCount ?? 0} 题</b>
                {todayAcc !== null && <Badge tone="ok">{todayAcc}% 正确</Badge>}
              </span>
              <span className="flex items-center gap-1.5">
                <Flame size={15} className="text-warn" />
                <b className="font-semibold text-fg">{overview?.streakDays ?? 0}</b>
                <span>天连学</span>
              </span>
              <span className="flex items-center gap-1.5">
                <CalendarClock size={15} className="text-primary" />
                <b className="font-semibold text-fg">{overview?.dueCount ?? 0}</b>
                <span>题待复习</span>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {overview && overview.dueCount > 0 ? (
              <Button variant="primary" icon={<Sparkles size={15} />} onClick={startDueReview}>
                立即复习（{overview.dueCount}）
              </Button>
            ) : active.length > 0 ? (
              <Button variant="primary" icon={<Play size={15} />} onClick={() => navigate({ name: 'session', sessionId: active[0].id })}>
                继续上次进度
              </Button>
            ) : (
              <Button variant="primary" icon={<FolderPlus size={15} />} onClick={newBank}>
                新建题库
              </Button>
            )}
            <Button variant="secondary" icon={<Upload size={15} />} onClick={() => navigate({ name: 'io' })}>
              导入文件
            </Button>
            <Button
              variant="ghost"
              icon={<Search size={15} />}
              onClick={() => window.dispatchEvent(new CustomEvent('open-command-search'))}
              className="md:hidden"
            >
              搜索
            </Button>
          </div>
        </div>
      </section>

      {backupDue && (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-warn/25 bg-warn-soft/70 px-4 py-2.5 text-xs sm:text-sm">
          <TriangleAlert size={16} className="shrink-0 text-warn" />
          <span className="flex-1 text-fg">
            {lastBackupAt ? '距离上次备份已超过 7 天' : '你还没有备份过数据'}，建议导出 .qbank.zip 防止清理缓存丢失。
          </span>
          <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'io' })}>
            去备份
          </Button>
        </div>
      )}

      {/* 断点续刷：柔和轻量进度行 */}
      {active.length > 0 && (
        <section className="mb-7">
          <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted">
            <Clock size={13} /> 进行中
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {active.slice(0, 4).map((s, idx) => {
              const answered = Object.keys(s.answers).filter((k) => (s.answers[k] ?? []).length).length;
              const pct = s.questionIds.length ? Math.round(((s.current + 1) / s.questionIds.length) * 100) : 0;
              return (
                <div
                  key={s.id}
                  style={{ '--stagger-i': idx } as React.CSSProperties}
                  onClick={() => navigate({ name: 'session', sessionId: s.id })}
                  className="animate-stagger group flex cursor-pointer items-center gap-3 rounded-xl border border-line/90 bg-surface px-4 py-3 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-sm active:scale-[0.99]"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary transition-transform duration-200 group-hover:scale-105">
                    <Play size={15} />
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
                    title="放弃此进度"
                    onClick={async (e) => {
                      e.stopPropagation();
                      await deleteSession(s.id);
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

      {/* 我的题库：统一克制配色 + 环形进度 + 丝滑悬停 */}
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-muted">我的题库（{banks?.length ?? 0}）</h2>
        <Button size="sm" variant="ghost" icon={<FolderPlus size={14} />} onClick={newBank}>
          新建题库
        </Button>
      </div>

      {banks && banks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line bg-surface p-6">
          <EmptyState
            icon={<BookMarked size={40} className="text-muted/70" />}
            title="还没有题库"
            desc="直接拖入 Word / PDF / Excel 试卷自动切题，或先创建示例题库体验完整功能。"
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
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2">
          {banks?.map((b, idx) => {
            const s = summary?.byBank.get(b.id) ?? { count: 0, done: 0, total: 0, correct: 0, wrong: 0, due: 0 };
            const progress = s.count ? Math.round((s.done / s.count) * 100) : 0;
            const acc = s.total ? Math.round((s.correct / s.total) * 100) : null;
            return (
              <div
                key={b.id}
                style={{ '--stagger-i': Math.min(idx, 10) } as React.CSSProperties}
                onClick={() => navigate({ name: 'bank', bankId: b.id })}
                className="animate-stagger group flex cursor-pointer flex-col rounded-2xl border border-line/90 bg-surface p-5 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-md active:scale-[0.995]"
              >
                <div className="mb-3 flex items-start gap-3.5">
                  {/* 细腻环形进度 */}
                  <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
                    <svg className="h-11 w-11 -rotate-90" viewBox="0 0 36 36">
                      <circle cx="18" cy="18" r="15" fill="none" stroke="var(--surface-2)" strokeWidth="2.8" />
                      <circle
                        cx="18"
                        cy="18"
                        r="15"
                        fill="none"
                        stroke="var(--primary)"
                        strokeWidth="2.8"
                        strokeLinecap="round"
                        className="transition-all duration-500 ease-out"
                        strokeDasharray={`${(progress / 100) * 94.25} 94.25`}
                      />
                    </svg>
                    <span className="absolute text-[11px] font-semibold text-fg tabular-nums">{progress}%</span>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="truncate text-[15px] font-semibold tracking-tight transition-colors group-hover:text-primary">{b.name}</h3>
                      <ChevronRight size={16} className="shrink-0 text-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-primary" />
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-xs text-muted">{b.description || '点击进入管理章节、考点与真题套卷'}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted tabular-nums">
                      <span>
                        已刷 {s.done}/{s.count} 题
                      </span>
                      <span>正确率 {acc === null ? '—' : `${acc}%`}</span>
                      {s.wrong > 0 && <Badge tone="bad">错题 {s.wrong}</Badge>}
                      {s.due > 0 && <Badge tone="ok">待复习 {s.due}</Badge>}
                    </div>
                  </div>
                </div>

                <div className="mt-auto flex items-center gap-2 border-t border-line/60 pt-3.5" onClick={(e) => e.stopPropagation()}>
                  <Button
                    size="sm"
                    variant="soft"
                    className="flex-1"
                    icon={<Play size={14} />}
                    disabled={!s.count}
                    onClick={() => quickStartBank(b.id, b.name, 'practice')}
                  >
                    开始刷题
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
            );
          })}
        </div>
      )}
    </div>
  );
}
