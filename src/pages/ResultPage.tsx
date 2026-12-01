import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronLeft, Printer, RotateCcw, Trophy } from 'lucide-react';
import { db } from '../db/schema';
import { DEFAULT_GRADING, QUESTION_TYPE_LABEL, type Attempt, type GradingRules, type Question, type QuestionType, type SelfGrade } from '../db/types';
import { getGrading, rebuildStats, saveSession } from '../db/repo';
import { startListSession, startPaperExam } from '../db/sessionService';
import { computeResult, formatDuration } from '../core/result';
import { grade } from '../core/grading';
import { triggerFeedback } from '../core/feedback';
import { useUI } from '../store/ui';
import { QuestionView } from '../components/QuestionView';
import { PrintModal } from '../components/PrintModal';
import { PaperRoundsChart } from '../components/ProgressChart';
import { Badge, Button, Card, EmptyState, IconButton, cx, toast } from '../components/ui';

type Filter = 'all' | 'wrong' | 'pending' | 'unsure';

function useCountUp(target: number, duration = 480) {
  const [val, setVal] = useState(0);
  useEffect(() => {
    if (target <= 0) {
      setVal(0);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setVal(Math.round(target * eased * 100) / 100);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return val;
}

export function ResultPage({ sessionId }: { sessionId: string }) {
  const { navigate, prefs } = useUI();
  const s = useLiveQuery(() => db.sessions.get(sessionId), [sessionId]);
  const [rules, setRules] = useState<GradingRules>(DEFAULT_GRADING);
  const [filter, setFilter] = useState<Filter>('all');
  const [typeFilter, setTypeFilter] = useState<QuestionType | ''>('');
  const [printOpen, setPrintOpen] = useState(false);

  useEffect(() => {
    if (s) getGrading(s.bankId, s.paperId).then(setRules);
  }, [s?.bankId, s?.paperId]); // eslint-disable-line react-hooks/exhaustive-deps

  const qmap = useLiveQuery(async () => {
    if (!s) return null;
    const qs = (await db.questions.bulkGet(s.questionIds)).filter((q): q is Question => !!q);
    const pids = Array.from(new Set(qs.map((q) => q.parentId).filter((x): x is string => !!x)));
    const ps = (await db.questions.bulkGet(pids)).filter((q): q is Question => !!q);
    return new Map([...qs, ...ps].map((q) => [q.id, q]));
  }, [s?.id]);

  /** 同一套卷的历轮作答，用于各轮正误对比 */
  const rounds = useLiveQuery(async () => {
    if (!s?.paperId) return [];
    const sessions = (await db.sessions.where('paperId').equals(s.paperId).toArray()).filter((x) => x.status === 'finished').sort((a, b) => a.round - b.round);
    const attempts = await db.attempts.where('sessionId').anyOf(sessions.map((x) => x.id)).toArray();
    const byKey = new Map<string, Attempt>();
    attempts.forEach((a) => byKey.set(`${a.sessionId}:${a.questionId}`, a));
    return sessions.map((x) => ({ session: x, get: (qid: string) => byKey.get(`${x.id}:${qid}`) }));
  }, [s?.paperId, s?.updatedAt]);

  const computed = useMemo(() => (s && qmap ? computeResult(s, qmap, rules) : null), [s, qmap, rules]);
  const targetScore = s && computed ? (s.kind === 'exam' ? computed.result.score : computed.result.correctCount) : 0;
  const displayScore = useCountUp(targetScore);

  if (s === undefined || !qmap || !computed) return <div className="p-8 text-sm text-muted">加载中…</div>;
  if (s === null) return <EmptyState title="记录不存在" action={<Button onClick={() => navigate({ name: 'home' })}>返回</Button>} />;

  const { result, per } = computed;
  const isExam = s.kind === 'exam';
  const pct = result.fullScore ? Math.round((result.score / result.fullScore) * 100) : 0;
  const accuracyPct = result.correctCount + result.wrongCount ? Math.round((result.correctCount / (result.correctCount + result.wrongCount)) * 100) : 0;
  const evalPct = isExam ? pct : accuracyPct;
  const tier: { label: string; tone: 'ok' | 'primary' | 'warn' | 'bad' } =
    evalPct >= 90 ? { label: '优秀', tone: 'ok' } : evalPct >= 80 ? { label: '良好', tone: 'primary' } : evalPct >= 60 ? { label: '达标', tone: 'warn' } : { label: '继续加油', tone: 'bad' };
  const curRoundIdx = rounds ? rounds.findIndex((r) => r.session.id === s.id) : -1;
  const prevRoundScore = curRoundIdx > 0 ? rounds![curRoundIdx - 1]?.session.result?.score : undefined;
  const roundDelta = prevRoundScore !== undefined ? +(result.score - prevRoundScore).toFixed(1) : null;
  const totalTime = isExam ? s.elapsedSec : Object.values(s.timeSpent).reduce((a, b) => a + b, 0) / 1000;
  const wrongIds = s.questionIds.filter((id) => per[id] && per[id]!.correct === false);

  const onSelfGrade = async (qid: string, g: SelfGrade) => {
    const q = qmap.get(qid);
    if (!q) return;
    const next = { ...s, selfGrades: { ...s.selfGrades, [qid]: g } };
    const { result: r } = computeResult(next, qmap, rules);
    await saveSession({ ...next, result: r });
    const res = grade(q, s.answers[qid] ?? [], rules, g);
    const att = await db.attempts.where('sessionId').equals(s.id).filter((a) => a.questionId === qid).first();
    if (att) await db.attempts.update(att.id, { selfGrade: g, correct: res.correct, ratio: res.ratio });
    await rebuildStats([qid]);
  };

  const typeBreakdown = (() => {
    const order: QuestionType[] = ['single', 'multiple', 'judge', 'fill', 'subjective'];
    const map = new Map<QuestionType, { count: number; correct: number; score: number; full: number }>();
    for (const id of s.questionIds) {
      const q = qmap.get(id);
      if (!q || q.type === 'material') continue;
      const g = per[id];
      const full = isExam ? (s.scores[id] ?? 1) : 1;
      const entry = map.get(q.type) ?? { count: 0, correct: 0, score: 0, full: 0 };
      entry.count++;
      entry.full = Math.round((entry.full + full) * 100) / 100;
      if (g && g.correct !== null) {
        if (g.correct) entry.correct++;
        entry.score = Math.round((entry.score + g.ratio * full) * 100) / 100;
      }
      map.set(q.type, entry);
    }
    return order.filter((t) => map.has(t)).map((t) => ({ type: t, ...map.get(t)! }));
  })();

  const visible = s.questionIds.filter((id) => {
    const q = qmap.get(id);
    if (typeFilter && q?.type !== typeFilter) return false;
    const g = per[id];
    if (filter === 'wrong') return g && g.correct === false;
    if (filter === 'pending') return !g || g.correct === null;
    if (filter === 'unsure') return s.unsure[id];
    return true;
  });

  const printableList = visible.map((id) => qmap.get(id)).filter((q): q is Question => !!q);

  return (
    <div className="mx-auto max-w-5xl px-4 py-4 sm:px-8 sm:py-8">
      <div className="mb-5 space-y-3">
        <div className="flex items-center gap-2 sm:gap-3">
          <IconButton title="返回题库" onClick={() => navigate({ name: 'bank', bankId: s.bankId })}>
            <ChevronLeft size={20} />
          </IconButton>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-bold sm:text-xl">{s.title}</h1>
            <div className="text-[11px] text-muted sm:text-sm">
              {isExam ? `模考${s.paperId ? ` · 第 ${s.round} 轮` : ''}` : '练习结果'} · {new Date(s.finishedAt ?? s.startedAt).toLocaleString()}
            </div>
          </div>
          <Button size="sm" variant="ghost" icon={<Printer size={15} />} onClick={() => setPrintOpen(true)} disabled={!printableList.length}>
            打印<span className="hidden sm:inline"> / PDF</span>
          </Button>
        </div>
        {(wrongIds.length > 0 || s.paperId) && (
          <div className="flex gap-2">
            {wrongIds.length > 0 && (
              <Button
                size="sm"
                variant={s.paperId ? 'soft' : 'primary'}
                className="h-9.5 flex-1 sm:h-8.5 sm:flex-none"
                icon={<RotateCcw size={15} />}
                onClick={async () => {
                  const ns = await startListSession(s.bankId, wrongIds, `${s.title} · 错题重做`, prefs.shuffleOptions);
                  if (ns) navigate({ name: 'session', sessionId: ns.id });
                }}
              >
                重做错题（{wrongIds.length}）
              </Button>
            )}
            {s.paperId && (
              <Button
                size="sm"
                variant="primary"
                className="h-9.5 flex-1 sm:h-8.5 sm:flex-none"
                onClick={async () => {
                  const ns = await startPaperExam(s.paperId!, prefs.shuffleOptions);
                  if (!ns) return toast('套卷不存在', 'bad');
                  navigate({ name: 'session', sessionId: ns.id });
                }}
              >
                再考一轮
              </Button>
            )}
          </div>
        )}
      </div>

      <Card className="mb-5 grid gap-4 p-5 sm:grid-cols-5 sm:p-6">
        <div className="flex items-center gap-4 sm:col-span-2">
          <div className="relative flex h-14 w-14 shrink-0 items-center justify-center sm:h-16 sm:w-16">
            <svg className="h-full w-full -rotate-90" viewBox="0 0 64 64">
              <circle cx="32" cy="32" r="27" fill="none" stroke="var(--surface-2)" strokeWidth="5" />
              <circle
                cx="32"
                cy="32"
                r="27"
                fill="none"
                stroke={pct >= 60 ? 'var(--ok)' : 'var(--bad)'}
                strokeWidth="5"
                strokeLinecap="round"
                strokeDasharray={`${(Math.min(100, Math.max(0, isExam ? pct : s.questionIds.length ? (displayScore / s.questionIds.length) * 100 : 0)) / 100) * 169.65} 169.65`}
              />
            </svg>
            <div className={cx('absolute flex h-10 w-10 items-center justify-center rounded-full sm:h-12 sm:w-12', pct >= 60 ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad')}>
              <Trophy size={20} />
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <div className="text-2xl font-bold tabular-nums sm:text-3xl">
                {isExam ? +displayScore.toFixed(1) : Math.round(displayScore)}
                <span className="text-sm font-normal text-muted sm:text-base"> / {isExam ? result.fullScore : s.questionIds.length}</span>
              </div>
              <Badge tone={tier.tone}>{tier.label}</Badge>
              {roundDelta !== null && roundDelta !== 0 && (
                <Badge tone={roundDelta > 0 ? 'ok' : 'bad'}>较上轮 {roundDelta > 0 ? `+${roundDelta}` : roundDelta}</Badge>
              )}
            </div>
            <div className="mt-0.5 text-xs text-muted sm:text-sm">{isExam ? `得分率 ${pct}%` : `正确率 ${accuracyPct}%`} · 用时 {formatDuration(totalTime)}</div>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2.5 sm:col-span-3">
          <Stat label="答对" value={result.correctCount} tone="ok" />
          <Stat label="答错" value={result.wrongCount} tone="bad" />
          <Stat label={isExam ? '待评' : '未完成'} value={result.pendingCount} />
        </div>
      </Card>

      {typeBreakdown.length > 1 && (
        <Card className="mb-5 p-4 sm:p-5">
          <div className="mb-2.5 flex items-center justify-between text-xs text-muted">
            <span className="font-semibold text-fg">各题型表现</span>
            {typeFilter && (
              <button type="button" onClick={() => setTypeFilter('')} className="text-primary hover:underline">
                清除题型筛选
              </button>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {typeBreakdown.map((item) => {
              const rate = item.count ? Math.round((item.correct / item.count) * 100) : 0;
              const active = typeFilter === item.type;
              return (
                <button
                  key={item.type}
                  type="button"
                  onClick={() => {
                    triggerFeedback('tap');
                    setTypeFilter(active ? '' : item.type);
                  }}
                  className={cx(
                    'rounded-xl border px-3 py-2.5 text-left transition-colors',
                    active ? 'border-primary bg-primary-soft/70' : 'border-line/70 bg-bg/60 hover:bg-surface2/60',
                  )}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-fg">{QUESTION_TYPE_LABEL[item.type]}</span>
                    <span className={cx('font-semibold tabular-nums', rate >= 80 ? 'text-ok' : rate >= 60 ? 'text-warn' : 'text-bad')}>{rate}%</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface2">
                    <div
                      className={cx('h-full rounded-full', rate >= 80 ? 'bg-ok' : rate >= 60 ? 'bg-warn' : 'bg-bad')}
                      style={{ width: `${rate}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted tabular-nums">
                    <span>
                      对 {item.correct}/{item.count}
                    </span>
                    {isExam && (
                      <span>
                        {item.score}/{item.full} 分
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {rounds && rounds.length > 1 && (
        <Card className="mb-6 p-5">
          <div className="mb-3 text-sm font-semibold">各轮成绩进步曲线</div>
          <PaperRoundsChart
            rounds={rounds.map((r) => ({
              id: r.session.id,
              round: r.session.round,
              score: r.session.result?.score ?? 0,
              fullScore: r.session.result?.fullScore ?? result.fullScore,
            }))}
            currentSessionId={s.id}
            onSelectSession={(id) => navigate({ name: 'result', sessionId: id })}
          />
          <div className="mt-3 flex gap-2.5 overflow-x-auto pt-1">
            {rounds.map((r) => (
              <button
                key={r.session.id}
                type="button"
                onClick={() => navigate({ name: 'result', sessionId: r.session.id })}
                className={cx('min-w-24 shrink-0 rounded-theme border px-3.5 py-2 text-left', r.session.id === s.id ? 'border-primary bg-primary-soft' : 'border-line hover:bg-surface2')}
              >
                <div className="text-xs text-muted">第 {r.session.round} 轮</div>
                <div className="text-base font-bold tabular-nums">{r.session.result ? +r.session.result.score.toFixed(1) : '—'}</div>
              </button>
            ))}
          </div>
        </Card>
      )}

      <div className="mb-4 flex flex-wrap gap-1.5">
        {(
          [
            ['all', `全部 ${s.questionIds.length}`],
            ['wrong', `错题 ${result.wrongCount}`],
            ['pending', `${isExam ? '待评' : '未完成'} ${result.pendingCount}`],
            ['unsure', `不确定 ${Object.values(s.unsure).filter(Boolean).length}`],
          ] as [Filter, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setFilter(k)}
            className={cx('rounded-full border px-3 py-1 text-sm', filter === k ? 'border-primary bg-primary text-primary-fg' : 'border-line hover:bg-surface2')}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-4">
        {visible.map((id) => {
          const q = qmap.get(id);
          if (!q) return null;
          const g = per[id];
          const i = s.questionIds.indexOf(id);
          return (
            <Card key={id} className="p-5">
              <div className="mb-3 flex items-center gap-2 text-xs">
                {g === null || g === undefined ? (
                  <Badge>未作答</Badge>
                ) : g.correct === null ? (
                  <Badge tone="warn">待自评</Badge>
                ) : g.correct ? (
                  <Badge tone="ok">正确</Badge>
                ) : g.ratio > 0 ? (
                  <Badge tone="warn">部分正确 {Math.round(g.ratio * 100)}%</Badge>
                ) : (
                  <Badge tone="bad">错误</Badge>
                )}
                {isExam && <span className="text-muted">分值 {s.scores[id] ?? 1}</span>}
                {s.unsure[id] && <Badge tone="warn">不确定</Badge>}
                {s.timeSpent[id] ? <span className="text-muted">用时 {formatDuration(s.timeSpent[id] / 1000)}</span> : null}
                {rounds && rounds.length > 1 && (
                  <span className="ml-auto flex items-center gap-1 text-muted">
                    历轮：
                    {rounds.map((r) => {
                      const a = r.get(id);
                      return (
                        <span
                          key={r.session.id}
                          title={`第 ${r.session.round} 轮`}
                          className={cx('inline-block h-2.5 w-2.5 rounded-full', !a || a.correct === null ? 'bg-line' : a.correct ? 'bg-ok' : 'bg-bad')}
                        />
                      );
                    })}
                  </span>
                )}
              </div>
              <QuestionView
                question={q}
                parent={q.parentId ? qmap.get(q.parentId) : null}
                order={s.optionOrders[id]}
                response={s.answers[id] ?? []}
                reveal
                disabled
                analysisDefaultOpen={g?.correct !== true}
                index={i}
                selfGrade={s.selfGrades[id] ?? null}
                onSelfGrade={isExam && q.type === 'subjective' ? (gg) => onSelfGrade(id, gg) : undefined}
                gradingRules={rules}
                fontSize={prefs.fontSize}
              />
            </Card>
          );
        })}
        {visible.length === 0 && <div className="py-10 text-center text-sm text-muted">没有符合条件的题目</div>}
      </div>
      <PrintModal
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        title={filter === 'wrong' ? `${s.title} · 错题复盘` : s.title}
        questions={printableList}
        parents={qmap}
      />
    </div>
  );
}

function Stat({ label, value, tone, sub }: { label: string; value: number; tone?: 'ok' | 'bad'; sub?: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl bg-bg/80 px-3 py-2.5 text-center sm:items-start sm:px-4 sm:py-3 sm:text-left">
      <div className={cx('text-xl font-bold tabular-nums sm:text-2xl', tone === 'ok' && 'text-ok', tone === 'bad' && 'text-bad')}>{value}</div>
      <div className="text-[11px] text-muted sm:text-xs">{label}</div>
      {sub && <div className="mt-0.5 text-[11px] text-muted">{sub}</div>}
    </div>
  );
}
