import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronLeft, Printer, RotateCcw, Trophy } from 'lucide-react';
import { db } from '../db/schema';
import { DEFAULT_GRADING, type Attempt, type GradingRules, type Question, type SelfGrade } from '../db/types';
import { getGrading, rebuildStats, saveSession } from '../db/repo';
import { startListSession, startPaperExam } from '../db/sessionService';
import { computeResult, formatDuration } from '../core/result';
import { grade } from '../core/grading';
import { useUI } from '../store/ui';
import { QuestionView } from '../components/QuestionView';
import { PrintModal } from '../components/PrintModal';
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

  const visible = s.questionIds.filter((id) => {
    const g = per[id];
    if (filter === 'wrong') return g && g.correct === false;
    if (filter === 'pending') return !g || g.correct === null;
    if (filter === 'unsure') return s.unsure[id];
    return true;
  });

  const printableList = visible.map((id) => qmap.get(id)).filter((q): q is Question => !!q);

  return (
    <div className="mx-auto max-w-5xl px-5 py-5 sm:px-8 sm:py-8">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <IconButton title="返回题库" onClick={() => navigate({ name: 'bank', bankId: s.bankId })}>
          <ChevronLeft size={20} />
        </IconButton>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold sm:text-xl">{s.title}</h1>
          <div className="text-xs text-muted sm:text-sm">
            {isExam ? `模拟考试${s.paperId ? ` · 第 ${s.round} 轮` : ''}` : '练习结果'} · {new Date(s.finishedAt ?? s.startedAt).toLocaleString()}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" icon={<Printer size={15} />} onClick={() => setPrintOpen(true)} disabled={!printableList.length}>
            打印 / PDF
          </Button>
          {wrongIds.length > 0 && (
            <Button
              size="sm"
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
      </div>

      <Card className="relative mb-6 grid gap-4 overflow-hidden p-6 sm:grid-cols-5">
        {pct >= 80 && !prefs.reduceMotion && (
          <div className="pointer-events-none absolute left-14 top-14 z-10" aria-hidden="true">
            {[
              ['-42px', '-36px', '140deg', 'bg-primary'],
              ['-18px', '-48px', '210deg', 'bg-ok'],
              ['14px', '-50px', '95deg', 'bg-warn'],
              ['42px', '-38px', '260deg', 'bg-primary'],
              ['52px', '-10px', '180deg', 'bg-ok'],
              ['-50px', '-8px', '120deg', 'bg-warn'],
              ['-34px', '30px', '200deg', 'bg-ok'],
              ['36px', '28px', '160deg', 'bg-primary'],
              ['0px', '-56px', '300deg', 'bg-ok'],
              ['28px', '-46px', '220deg', 'bg-warn'],
            ].map(([cxVal, cyVal, crVal, color], idx) => (
              <span
                key={idx}
                style={{ '--cx': cxVal, '--cy': cyVal, '--cr': crVal } as React.CSSProperties}
                className={cx('animate-confetti absolute h-2 w-2 rounded-xs', color)}
              />
            ))}
          </div>
        )}
        <div className="flex items-center gap-4 sm:col-span-2">
          <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
            <svg className="h-16 w-16 -rotate-90" viewBox="0 0 64 64">
              <circle cx="32" cy="32" r="27" fill="none" stroke="var(--surface-2)" strokeWidth="5" />
              <circle
                cx="32"
                cy="32"
                r="27"
                fill="none"
                stroke={pct >= 60 ? 'var(--ok)' : 'var(--bad)'}
                strokeWidth="5"
                strokeLinecap="round"
                className="transition-all duration-700 ease-out"
                strokeDasharray={`${(Math.min(100, Math.max(0, isExam ? pct : s.questionIds.length ? (displayScore / s.questionIds.length) * 100 : 0)) / 100) * 169.65} 169.65`}
              />
            </svg>
            <div className={cx('animate-pop absolute flex h-12 w-12 items-center justify-center rounded-full', pct >= 60 ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad')}>
              <Trophy size={22} />
            </div>
          </div>
          <div>
            <div className="text-3xl font-bold tabular-nums">
              {isExam ? +displayScore.toFixed(1) : Math.round(displayScore)}
              <span className="text-base font-normal text-muted"> / {isExam ? result.fullScore : s.questionIds.length}</span>
            </div>
            <div className="text-sm text-muted">{isExam ? `得分率 ${pct}%` : `正确率 ${result.correctCount + result.wrongCount ? Math.round((result.correctCount / (result.correctCount + result.wrongCount)) * 100) : 0}%`}</div>
          </div>
        </div>
        <Stat label="答对" value={result.correctCount} tone="ok" />
        <Stat label="答错" value={result.wrongCount} tone="bad" />
        <Stat label={isExam ? '待自评' : '未完成 / 待自评'} value={result.pendingCount} sub={`用时 ${formatDuration(totalTime)}`} />
      </Card>

      {rounds && rounds.length > 1 && (
        <Card className="mb-6 overflow-x-auto p-5">
          <div className="mb-3 text-sm font-semibold">各轮成绩对比</div>
          <div className="flex gap-3">
            {rounds.map((r) => (
              <button
                key={r.session.id}
                type="button"
                onClick={() => navigate({ name: 'result', sessionId: r.session.id })}
                className={cx('min-w-28 rounded-theme border px-4 py-2 text-left', r.session.id === s.id ? 'border-primary bg-primary-soft' : 'border-line hover:bg-surface2')}
              >
                <div className="text-xs text-muted">第 {r.session.round} 轮</div>
                <div className="text-lg font-bold">{r.session.result ? +r.session.result.score.toFixed(1) : '—'}</div>
              </button>
            ))}
          </div>
        </Card>
      )}

      <div className="mb-4 flex gap-1.5">
        {(
          [
            ['all', `全部 ${s.questionIds.length}`],
            ['wrong', `错题 ${result.wrongCount}`],
            ['pending', `${isExam ? '待自评' : '未完成/待自评'} ${result.pendingCount}`],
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
    <div className="flex flex-col justify-center rounded-theme bg-surface2 px-4 py-3">
      <div className={cx('text-2xl font-bold', tone === 'ok' && 'text-ok', tone === 'bad' && 'text-bad')}>{value}</div>
      <div className="text-xs text-muted">{label}</div>
      {sub && <div className="mt-0.5 text-[11px] text-muted">{sub}</div>}
    </div>
  );
}
