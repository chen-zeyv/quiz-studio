import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock,
  Flame,
  History,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Sparkles,
  Star,
  StickyNote,
  X,
  XCircle,
} from 'lucide-react';
import { db } from '../db/schema';
import { DEFAULT_GRADING, type Attempt, type GradingRules, type Question, type SelfGrade, type Session } from '../db/types';
import { getGrading, rebuildStats, recordAttempt, saveNote, saveSession, toggleStar } from '../db/repo';
import { grade, isAnswered, type GradeResult } from '../core/grading';
import { computeResult, formatDuration } from '../core/result';
import { triggerFeedback } from '../core/feedback';
import { getPlatform } from '../core/platform';
import { uid } from '../core/id';
import { useUI } from '../store/ui';
import { QuestionView, answerLabel } from '../components/QuestionView';
import { QuestionEditor } from '../components/QuestionEditor';
import { Badge, Button, EmptyState, IconButton, Kbd, Textarea, confirmDialog, cx, toast, useModalLayer } from '../components/ui';

const snapshotOf = (q: Question) => ({ stem: q.stem, options: q.options, answer: q.answer, type: q.type });

/** 检测触摸起点是否位于输入框或可横向滚动的容器（代码块/表格/公式），避免切题手势抢占 */
function shouldIgnoreSwipe(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== boundary) {
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
    if (el.scrollWidth > el.clientWidth + 2) {
      const ox = window.getComputedStyle(el).overflowX;
      if (ox === 'auto' || ox === 'scroll' || tag === 'PRE' || tag === 'TABLE' || el.classList.contains('katex-display')) {
        return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

/** 独立模考计时器：内部维护每秒 tick 并通过 ref 回写 elapsedSec，避免每秒触发整页与答题卡重渲染 */
function ExamTimer({
  sessionId,
  initialElapsedSec,
  durationMin,
  paused,
  elapsedSecRef,
  dirtyRef,
  onTogglePause,
  onTimeUp,
}: {
  sessionId: string;
  initialElapsedSec: number;
  durationMin: number;
  paused: boolean;
  elapsedSecRef: React.MutableRefObject<number>;
  dirtyRef: React.MutableRefObject<boolean>;
  onTogglePause: () => void;
  onTimeUp: () => void;
}) {
  const [sec, setSec] = useState(initialElapsedSec);
  const onTimeUpRef = useRef(onTimeUp);
  onTimeUpRef.current = onTimeUp;
  const firedRef = useRef(false);

  useEffect(() => {
    setSec(initialElapsedSec);
    elapsedSecRef.current = initialElapsedSec;
    firedRef.current = false;
  }, [sessionId, initialElapsedSec, elapsedSecRef]);

  useEffect(() => {
    if (paused) return;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      setSec((prev) => {
        const next = prev + 1;
        elapsedSecRef.current = next;
        dirtyRef.current = true;
        return next;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [paused, elapsedSecRef, dirtyRef]);

  const remaining = durationMin > 0 ? durationMin * 60 - sec : null;
  useEffect(() => {
    if (remaining !== null && remaining <= 0 && !firedRef.current) {
      firedRef.current = true;
      onTimeUpRef.current();
    }
  }, [remaining]);

  return (
    <div className="flex items-center gap-1">
      <div
        className={cx(
          'flex items-center gap-1 rounded-theme px-2 py-1 font-mono text-xs font-semibold sm:text-sm',
          paused ? 'bg-warn-soft text-warn' : remaining !== null && remaining < 300 ? 'bg-bad-soft text-bad' : 'bg-surface2',
        )}
      >
        <Clock size={14} />
        {remaining !== null ? formatDuration(Math.max(0, remaining)) : formatDuration(sec)}
      </div>
      <IconButton title={paused ? '继续 (P)' : '暂停 (P)'} onClick={onTogglePause}>
        {paused ? <Play size={16} className="text-primary" /> : <Pause size={16} />}
      </IconButton>
    </div>
  );
}

export function SessionPage({ sessionId }: { sessionId: string }) {
  const { navigate, prefs, setPrefs } = useUI();
  const [s, setS] = useState<Session | null>(null);
  const [rules, setRules] = useState<GradingRules>(DEFAULT_GRADING);
  const [missing, setMissing] = useState(false);
  const [eliminated, setEliminated] = useState<Record<string, string[]>>({});
  const [lastAttempt, setLastAttempt] = useState<Record<string, string>>({});
  const [cardOpen, setCardOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true));
  const [isMobileSheet, setIsMobileSheet] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 1024 : false));
  const [editing, setEditing] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [paused, setPaused] = useState(false);
  const [compactMemorize, setCompactMemorize] = useState(false);
  const [combo, setCombo] = useState(0);
  const [slideDir, setSlideDir] = useState<'next' | 'prev'>('next');
  const [autoNextPending, setAutoNextPending] = useState(false);
  const [graduatedQid, setGraduatedQid] = useState<string | null>(null);
  const [cardFilter, setCardFilter] = useState<'all' | 'todo' | 'flagged'>('all');
  const [focusedOpt, setFocusedOpt] = useState<number | null>(null);
  const [multiConfirmOnce, setMultiConfirmOnce] = useState(false);

  const sRef = useRef<Session | null>(null);
  sRef.current = s;
  const elapsedSecRef = useRef(0);
  const dirty = useRef(false);
  const finished = useRef(false);
  const submittingQidsRef = useRef<Set<string>>(new Set());
  const enterAt = useRef(Date.now());
  const autoNextTimer = useRef<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setIsMobileSheet(window.innerWidth < 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 移动端答题卡为全屏抽屉，纳入弹窗栈以确保安卓返回键先关闭抽屉而不是直接退出刷题页
  useModalLayer(cardOpen && isMobileSheet, () => setCardOpen(false));

  const clearAutoNext = useCallback(() => {
    if (autoNextTimer.current !== null) {
      window.clearTimeout(autoNextTimer.current);
      autoNextTimer.current = null;
    }
    setAutoNextPending(false);
  }, []);

  // ── 加载会话 ──
  useEffect(() => {
    let alive = true;
    submittingQidsRef.current.clear();
    (async () => {
      const ss = await db.sessions.get(sessionId);
      if (!alive) return;
      if (!ss) return setMissing(true);
      if (ss.status === 'finished') return navigate({ name: 'result', sessionId });
      const initSec = ss.elapsedSec ?? 0;
      elapsedSecRef.current = initSec;
      setS({ ...ss, elapsedSec: initSec });
      const gr = await getGrading(ss.bankId, ss.paperId);
      if (!alive) return;
      setRules(gr);
      enterAt.current = Date.now();
    })();
    return () => {
      alive = false;
    };
  }, [sessionId, navigate]);

  // ── 自动保存草稿（断点续刷 / 模考中途退出恢复） ──
  const flush = useCallback(() => {
    if (dirty.current && sRef.current && !finished.current) {
      dirty.current = false;
      saveSession({ ...sRef.current, elapsedSec: elapsedSecRef.current });
    }
  }, []);
  useEffect(() => {
    const t = setInterval(flush, 800);
    window.addEventListener('beforeunload', flush);
    return () => {
      clearInterval(t);
      clearAutoNext();
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, [flush, clearAutoNext]);

  const update = useCallback((fn: (cur: Session) => Session) => {
    setS((cur) => (cur ? fn(cur) : cur));
    dirty.current = true;
  }, []);

  // ── 题目（实时查询：原地改题后立即生效） ──
  const qmap = useLiveQuery(async () => {
    if (!s) return null;
    const qs = (await db.questions.bulkGet(s.questionIds)).filter((q): q is Question => !!q);
    const parentIds = Array.from(new Set(qs.map((q) => q.parentId).filter((x): x is string => !!x)));
    const parents = (await db.questions.bulkGet(parentIds)).filter((q): q is Question => !!q);
    return new Map([...qs, ...parents].map((q) => [q.id, q]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.id]);

  const idx = s?.current ?? 0;
  const qid = s?.questionIds[idx] ?? '';
  const q = qmap?.get(qid);
  const parent = q?.parentId ? qmap?.get(q.parentId) : null;
  const stat = useLiveQuery(() => (qid ? db.stats.get(qid) : undefined), [qid]);
  const history = useLiveQuery(
    () => (qid && s?.kind === 'practice' ? db.attempts.where('questionId').equals(qid).reverse().sortBy('createdAt') : Promise.resolve([] as Attempt[])),
    [qid, s?.kind],
  );

  const isExam = s?.kind === 'exam';
  const isMemorize = s?.kind === 'memorize';
  const submitted = !!(s && s.submitted[qid]);
  const reveal = isMemorize || (!isExam && submitted);
  const response = s?.answers[qid] ?? [];

  useEffect(() => {
    setFocusedOpt(null);
    setMultiConfirmOnce(false);
  }, [qid, reveal]);

  // 桌面端切到未提交的填空题时自动聚焦第 1 空，实现纯键盘作答
  useEffect(() => {
    if (!q || q.type !== 'fill' || reveal || paused || editing || getPlatform().isTouch) return;
    const t = window.setTimeout(() => {
      const el = document.querySelector<HTMLInputElement>('input[data-fill-index="0"]');
      if (el && !el.disabled) el.focus();
    }, 30);
    return () => window.clearTimeout(t);
  }, [qid, q?.type, reveal, paused, editing]);

  // ── 移动端刷题/背题/模考期间保持屏幕常亮（暂停或切到后台自动释放） ──
  useEffect(() => {
    if (!s || paused || !getPlatform().isTouch) return;
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock;
    if (!wl) return;
    let sentinel: { release: () => Promise<void> } | null = null;
    let alive = true;
    const acquire = () => {
      if (!alive || document.visibilityState !== 'visible') return;
      wl.request('screen')
        .then((lock) => {
          if (!alive) lock.release().catch(() => {});
          else sentinel = lock;
        })
        .catch(() => {});
    };
    acquire();
    const onVis = () => {
      if (document.visibilityState === 'visible') acquire();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVis);
      sentinel?.release().catch(() => {});
    };
  }, [s?.id, paused]);

  // 模考计时已抽离至独立 <ExamTimer /> 子组件，避免每秒 tick 触发整页重渲染

  /** 离开当前题时累计用时（练习已提交的题或暂停中不再计时） */
  const accrueTime = useCallback(
    (cur: Session): Session => {
      const id = cur.questionIds[cur.current];
      const delta = Date.now() - enterAt.current;
      enterAt.current = Date.now();
      if (!id || (cur.kind === 'practice' && cur.submitted[id])) return cur;
      return { ...cur, timeSpent: { ...cur.timeSpent, [id]: (cur.timeSpent[id] ?? 0) + delta } };
    },
    [],
  );

  const togglePause = useCallback(() => {
    if (!isExam) return;
    setPaused((p) => {
      if (!p) {
        update((cur) => accrueTime(cur));
      } else {
        enterAt.current = Date.now();
      }
      return !p;
    });
  }, [isExam, update, accrueTime]);

  const goTo = useCallback(
    (i: number) => {
      clearAutoNext();
      const curIdx = sRef.current?.current ?? 0;
      if (i !== curIdx) {
        setSlideDir(i < curIdx ? 'prev' : 'next');
        scrollAreaRef.current?.scrollTo({ top: 0 });
      }
      update((cur) => {
        const next = Math.max(0, Math.min(cur.questionIds.length - 1, i));
        if (next === cur.current) return cur;
        return { ...accrueTime(cur), current: next };
      });
    },
    [update, accrueTime, clearAutoNext],
  );

  const setAnswer = (r: string[], fromKeyboard = false) => {
    setMultiConfirmOnce(false);
    if (!fromKeyboard) setFocusedOpt(null);
    update((cur) => ({ ...cur, answers: { ...cur.answers, [qid]: r } }));
    if (!isExam && !isMemorize && !submitted && prefs.instantSubmit && q && (q.type === 'single' || q.type === 'judge') && r.length > 0) {
      void submit(r);
    }
  };

  const record = async (question: Question, resp: string[], g: GradeResult, selfGrade: SelfGrade | null, spent: number, unsure: boolean) => {
    const a: Attempt = {
      id: uid(),
      questionId: question.id,
      bankId: question.bankId,
      sessionId,
      kind: s!.kind,
      response: resp,
      correct: g.correct,
      ratio: g.ratio,
      selfGrade,
      unsure,
      durationMs: spent,
      questionVersion: question.version,
      snapshot: snapshotOf(question),
      createdAt: Date.now(),
    };
    await recordAttempt(a);
    setLastAttempt((m) => ({ ...m, [question.id]: a.id }));
  };

  const handleToggleStar = async () => {
    if (!q) return;
    const wasStarred = !!stat?.starred;
    triggerFeedback('tap');
    await toggleStar(qid, q.bankId);
    toast(wasStarred ? '已取消收藏' : '已加入收藏', wasStarred ? 'default' : 'ok');
  };

  // ── 练习：提交判分 ──
  const submit = async (overrideResp?: string[]) => {
    if (!s || !q || isExam || isMemorize || submitted || submittingQidsRef.current.has(qid)) return;
    const ans = overrideResp ?? response;
    if (q.type !== 'subjective' && !isAnswered(q, ans)) {
      triggerFeedback('bad');
      return toast('请先选择或输入答案');
    }
    submittingQidsRef.current.add(qid);
    const spent = (s.timeSpent[qid] ?? 0) + (Date.now() - enterAt.current);
    enterAt.current = Date.now();
    update((cur) => ({ ...cur, answers: overrideResp ? { ...cur.answers, [qid]: ans } : cur.answers, submitted: { ...cur.submitted, [qid]: true }, timeSpent: { ...cur.timeSpent, [qid]: spent } }));
    if (q.type === 'subjective') {
      triggerFeedback('tap');
      return; // 等待自评
    }
    const wasInWrong = !!stat?.inWrongBook;
    const g = grade(q, ans, rules);
    const nextCombo = g.correct ? combo + 1 : 0;
    setCombo(nextCombo);
    await record(q, ans, g, null, spent, !!s.unsure[qid]);
    let graduated = false;
    if (wasInWrong && g.correct && !s.unsure[qid]) {
      const updated = await db.stats.get(qid);
      if (updated && !updated.inWrongBook) {
        graduated = true;
        setGraduatedQid(qid);
        toast('已攻克！连续答对达标，本题已移出错题本', 'ok');
      }
    }
    const isMilestone = g.correct && (nextCombo === 3 || nextCombo === 5 || (nextCombo >= 10 && nextCombo % 5 === 0));
    if (graduated || isMilestone) {
      triggerFeedback('milestone');
    } else {
      triggerFeedback(g.correct ? 'ok' : 'bad');
    }
    // 有解析或标了不确定的题不自动跳题；使用受控 timer + 倒计时进度条，支持随时取消
    if (g.correct && !s.unsure[qid] && prefs.autoNext && idx < s.questionIds.length - 1 && !q.analysis.trim()) {
      clearAutoNext();
      setAutoNextPending(true);
      const targetIdx = idx + 1;
      autoNextTimer.current = window.setTimeout(() => {
        autoNextTimer.current = null;
        setAutoNextPending(false);
        goTo(targetIdx);
      }, 750);
    }
  };

  const onSelfGrade = async (g: SelfGrade) => {
    if (!s || !q) return;
    triggerFeedback(g === 'right' ? 'ok' : 'bad');
    update((cur) => ({ ...cur, selfGrades: { ...cur.selfGrades, [qid]: g } }));
    const res = grade(q, response, rules, g);
    const existing = lastAttempt[qid];
    if (existing) {
      await db.attempts.update(existing, { selfGrade: g, correct: res.correct, ratio: res.ratio });
      await rebuildStats([qid]);
    } else {
      await record(q, response, res, g, s.timeSpent[qid] ?? 0, !!s.unsure[qid]);
    }
  };

  const toggleUnsure = async () => {
    if (!s || !q || isMemorize) return;
    const v = !s.unsure[qid];
    update((cur) => ({ ...cur, unsure: { ...cur.unsure, [qid]: v } }));
    const a = lastAttempt[qid];
    if (a) {
      await db.attempts.update(a, { unsure: v });
      await rebuildStats([qid]);
    }
    toast(v ? '已标记为“不确定 / 猜的”，不计入连对次数' : '已取消不确定标记');
  };

  const redo = () => {
    clearAutoNext();
    submittingQidsRef.current.delete(qid);
    update((cur) => {
      const { [qid]: _a, ...answers } = cur.answers;
      const { [qid]: _b, ...submittedMap } = cur.submitted;
      const { [qid]: _c, ...selfGrades } = cur.selfGrades;
      void _a;
      void _b;
      void _c;
      return { ...cur, answers, submitted: submittedMap, selfGrades, timeSpent: { ...cur.timeSpent, [qid]: 0 } };
    });
    setLastAttempt(({ [qid]: _x, ...rest }) => (void _x, rest));
    setEliminated(({ [qid]: _y, ...rest }) => (void _y, rest));
    enterAt.current = Date.now();
  };

  // ── 结束会话 ──
  const finish = useCallback(
    async (auto = false) => {
      clearAutoNext();
      const cur = sRef.current;
      if (!cur || !qmap || finished.current) return;
      if (cur.kind === 'exam' && !auto) {
        const unanswered = cur.questionIds.filter((id) => {
          const qq = qmap.get(id);
          return qq && !isAnswered(qq, cur.answers[id]);
        }).length;
        const ok = await confirmDialog('确认交卷？', unanswered ? `还有 ${unanswered} 题未作答，未作答按 0 分计。` : '交卷后将统一批改并给出成绩。', { okText: '交卷' });
        if (!ok) return;
      }
      if (cur.kind === 'memorize') {
        finished.current = true;
        triggerFeedback('milestone');
        await saveSession({ ...cur, status: 'finished', finishedAt: Date.now() });
        toast('背题完成', 'ok');
        return navigate({ name: 'bank', bankId: cur.bankId });
      }
      finished.current = true;
      const base = paused ? cur : accrueTime(cur);
      const next = { ...base, elapsedSec: elapsedSecRef.current };
      const { result, per } = computeResult(next, qmap, rules);
      if (next.kind === 'exam') {
        const t = Date.now();
        const attempts: Attempt[] = next.questionIds
          .map((id, i): Attempt | null => {
            const qq = qmap.get(id);
            if (!qq) return null;
            const g = per[id] ?? { correct: false, ratio: 0 };
            return {
              id: uid(),
              questionId: id,
              bankId: qq.bankId,
              sessionId: next.id,
              kind: 'exam',
              response: next.answers[id] ?? [],
              correct: g.correct,
              ratio: g.ratio,
              selfGrade: next.selfGrades[id] ?? null,
              unsure: !!next.unsure[id],
              durationMs: next.timeSpent[id] ?? 0,
              questionVersion: qq.version,
              snapshot: snapshotOf(qq),
              createdAt: t + i,
            };
          })
          .filter((a): a is Attempt => a !== null);
        await db.attempts.bulkPut(attempts);
        await rebuildStats(attempts.map((a) => a.questionId));
      }
      await saveSession({ ...next, status: 'finished', finishedAt: Date.now(), result });
      dirty.current = false;
      triggerFeedback(auto ? 'bad' : 'milestone');
      if (auto) toast('考试时间到，已自动交卷', 'bad');
      navigate({ name: 'result', sessionId: next.id });
    },
    [qmap, rules, navigate, accrueTime, clearAutoNext, paused],
  );

  // ── 快捷键 ──
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (!s || !q || editing || document.querySelector('[role="dialog"]')) return;
    if (paused) {
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        togglePause();
      }
      return;
    }
    const target = e.target as HTMLElement;
    const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
    if (typing) {
      if (e.key === 'Escape') {
        e.preventDefault();
        target.blur();
        return;
      }
      if (e.key === 'Enter' && (target.tagName === 'INPUT' || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        // 多空填空题按 Enter 依次跳下一空，最后一空再按 Enter 直接提交
        if (target.tagName === 'INPUT' && target.dataset.fillIndex !== undefined && !e.ctrlKey && !e.metaKey) {
          const nextIdx = Number(target.dataset.fillIndex) + 1;
          const nextEl = document.querySelector<HTMLInputElement>(`input[data-fill-index="${nextIdx}"]`);
          if (nextEl && !nextEl.disabled) {
            nextEl.focus();
            return;
          }
        }
        if (!isExam && !isMemorize && !submitted) submit();
        else goTo(idx + 1);
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key;
    const choice = q.type === 'single' || q.type === 'multiple';
    const order = s.optionOrders[qid] ?? q.options.map((o) => o.id);
    const optCount = choice ? order.length : q.type === 'judge' ? 2 : 0;
    const canPick = !reveal && !(isExam && s.status !== 'active') && optCount > 0;

    // 主观题翻开参考答案后支持 1/2/3 快捷自评
    if (q.type === 'subjective' && reveal && !isExam && !isMemorize && /^[1-3]$/.test(key)) {
      const grades: SelfGrade[] = ['right', 'partial', 'wrong'];
      void onSelfGrade(grades[Number(key) - 1]);
      e.preventDefault();
      return;
    }

    let optIndex = -1;
    if (/^[1-9]$/.test(key)) optIndex = Number(key) - 1;
    else if (choice && /^[a-hA-H]$/.test(key) && !['e', 'E', 'g', 'G', 's', 'S', 'u', 'U'].includes(key)) {
      optIndex = key.toUpperCase().charCodeAt(0) - 65;
    }
    if (optIndex >= 0 && canPick) {
      if (choice && optIndex < order.length) {
        const id = order[optIndex];
        setFocusedOpt(optIndex);
        if (q.type === 'multiple') setAnswer(response.includes(id) ? response.filter((r) => r !== id) : [...response, id], true);
        else setAnswer([id], true);
        e.preventDefault();
        return;
      }
      if (q.type === 'judge' && optIndex < 2) {
        setFocusedOpt(optIndex);
        setAnswer([optIndex === 0 ? 'true' : 'false'], true);
        e.preventDefault();
        return;
      }
    }
    const valueAt = (i: number) => (choice ? order[i] : i === 0 ? 'true' : 'false');
    const currentSelectedIdx = (): number => {
      if (q.type === 'judge') return response[0] === 'true' ? 0 : response[0] === 'false' ? 1 : -1;
      if (choice && response.length > 0) return order.indexOf(response[response.length - 1]);
      return -1;
    };
    switch (key) {
      case 'ArrowDown': {
        if (!canPick) return;
        const base = focusedOpt !== null ? focusedOpt : currentSelectedIdx();
        const next = base < 0 ? 0 : (base + 1) % optCount;
        setFocusedOpt(next);
        triggerFeedback('tap');
        break;
      }
      case 'ArrowUp': {
        if (!canPick) return;
        const base = focusedOpt !== null ? focusedOpt : currentSelectedIdx();
        const next = base < 0 ? optCount - 1 : (base - 1 + optCount) % optCount;
        setFocusedOpt(next);
        triggerFeedback('tap');
        break;
      }
      case 'ArrowLeft':
        goTo(idx - 1);
        break;
      case 'ArrowRight':
        goTo(idx + 1);
        break;
      case 'Enter':
        if (canPick && q.type === 'multiple') {
          if (response.length === 0) {
            if (focusedOpt !== null && focusedOpt < optCount) {
              setAnswer([valueAt(focusedOpt)], true);
              toast('已选中当前项；多选题用 空格 勾选更多，选完按 Enter 提交');
            } else if (!isExam && !isMemorize && !submitted) {
              void submit();
            }
          } else if (!isExam && !isMemorize && !submitted) {
            // 多选题仅选 1 项时防误交漏选保护：再按一次 Enter 才正式提交
            if (response.length === 1 && !multiConfirmOnce) {
              setMultiConfirmOnce(true);
              triggerFeedback('tap');
              toast('多选题当前仅选了 1 项：按 空格 可继续勾选，再按一次 Enter 确认提交');
            } else {
              void submit();
            }
          } else if (idx < s.questionIds.length - 1) {
            goTo(idx + 1);
          }
        } else if (canPick && focusedOpt !== null && focusedOpt < optCount) {
          const val = valueAt(focusedOpt);
          if (!isExam && !isMemorize && !submitted) {
            void submit([val]);
          } else {
            if (response[0] !== val) setAnswer([val], true);
            else if (idx < s.questionIds.length - 1) goTo(idx + 1);
          }
        } else if (!isExam && !isMemorize && !submitted) {
          void submit();
        } else if (idx < s.questionIds.length - 1) {
          goTo(idx + 1);
        } else if (!isExam) {
          void finish(false);
        }
        break;
      case ' ':
        if (canPick && focusedOpt !== null && focusedOpt < optCount) {
          const val = valueAt(focusedOpt);
          if (q.type === 'multiple') setAnswer(response.includes(val) ? response.filter((r) => r !== val) : [...response, val], true);
          else setAnswer([val], true);
          e.preventDefault();
          return;
        }
        if (isMemorize || (!isExam && submitted && idx < s.questionIds.length - 1)) {
          e.preventDefault();
          goTo(idx + 1);
        }
        return;
      case 's':
      case 'S':
        handleToggleStar();
        break;
      case 'u':
      case 'U':
        toggleUnsure();
        break;
      case 'e':
      case 'E':
        setEditing(true);
        break;
      case 'n':
      case 'N':
        if (reveal && !isMemorize) window.dispatchEvent(new CustomEvent('focus-question-note'));
        else return;
        break;
      case 'r':
      case 'R':
        if (submitted && !isExam) redo();
        break;
      case 'g':
      case 'G':
        setCardOpen((v) => !v);
        break;
      case 'f':
      case 'F':
        setPrefs({ focusMode: !prefs.focusMode });
        break;
      case '+':
      case '=':
        setPrefs({ fontSize: Math.min(22, prefs.fontSize + 1) });
        break;
      case '-':
        setPrefs({ fontSize: Math.max(13, prefs.fontSize - 1) });
        break;
      case 'p':
      case 'P':
        if (isExam) togglePause();
        else return;
        break;
      case '?':
        setShowHelp((v) => !v);
        break;
      default:
        return;
    }
    e.preventDefault();
  };
  useEffect(() => {
    const fn = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, []);

  const statusOf = useMemo(() => {
    return (id: string): 'current' | 'ok' | 'bad' | 'partial' | 'answered' | 'pending' | 'none' => {
      if (!s || !qmap) return 'none';
      const qq = qmap.get(id);
      if (!qq) return 'none';
      const ans = s.answers[id];
      if (!isExam && !isMemorize && s.submitted[id]) {
        const g = grade(qq, ans ?? [], rules, s.selfGrades[id]);
        if (g.correct === null) return 'pending';
        return g.correct ? 'ok' : g.ratio > 0 ? 'partial' : 'bad';
      }
      return isAnswered(qq, ans) ? 'answered' : 'none';
    };
  }, [s, qmap, rules, isExam, isMemorize]);

  const elimList = eliminated[qid];
  const elimSet = useMemo(() => new Set(elimList ?? []), [elimList]);
  const handleToggleEliminate = useCallback(
    (oid: string) =>
      setEliminated((m) => {
        const set = new Set(m[qid] ?? []);
        if (set.has(oid)) set.delete(oid);
        else set.add(oid);
        return { ...m, [qid]: Array.from(set) };
      }),
    [qid],
  );

  if (missing) return <EmptyState title="会话不存在或已被删除" action={<Button onClick={() => navigate({ name: 'home' })}>返回首页</Button>} />;
  if (!s || !qmap) return <div className="p-8 text-sm text-muted">加载中…</div>;
  if (!q) {
    return (
      <EmptyState
        title="这道题已被删除"
        action={
          <div className="flex gap-2">
            <Button onClick={() => goTo(idx + 1)}>下一题</Button>
            <Button onClick={() => navigate({ name: 'bank', bankId: s.bankId })}>返回题库</Button>
          </div>
        }
      />
    );
  }

  const total = s.questionIds.length;
  const doneCount = isExam || isMemorize ? s.questionIds.filter((id) => statusOf(id) !== 'none').length : Object.keys(s.submitted).length;
  const allDone = !isExam && !isMemorize && s.questionIds.every((id) => s.submitted[id]);
  const curGrade = reveal && !isMemorize ? grade(q, response, rules, s.selfGrades[qid]) : null;

  const exitSession = async () => {
    clearAutoNext();
    if (sRef.current && !finished.current) {
      const base = paused ? sRef.current : accrueTime(sRef.current);
      const next = { ...base, elapsedSec: elapsedSecRef.current };
      sRef.current = next;
      dirty.current = false;
      await saveSession(next);
    }
    navigate({ name: 'bank', bankId: s.bankId });
  };

  return (
    <div className="flex h-full flex-col">
      {/* 顶栏 */}
      <header className="no-print flex items-center gap-1.5 border-b border-line/80 bg-surface px-3 py-2.5 sm:gap-3 sm:px-5">
        <IconButton title="退出" onClick={exitSession}>
          <ChevronLeft size={20} />
        </IconButton>
        <div className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{s.title}</div>
        <button
          type="button"
          title="打开答题卡 (G)"
          onClick={() => {
            triggerFeedback('tap');
            setCardOpen((v) => !v);
          }}
          className="shrink-0 whitespace-nowrap rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-semibold text-muted tabular-nums transition-colors hover:text-fg"
        >
          {idx + 1}/{total}
        </button>
        {isExam && (
          <ExamTimer
            sessionId={s.id}
            initialElapsedSec={s.elapsedSec}
            durationMin={s.durationMin}
            paused={paused}
            elapsedSecRef={elapsedSecRef}
            dirtyRef={dirty}
            onTogglePause={togglePause}
            onTimeUp={() => finish(true)}
          />
        )}
        {!isExam && !isMemorize && combo >= 2 && (
          <div
            key={combo}
            title={`连对 ${combo} 题`}
            className={cx(
              'combo-pop flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium tabular-nums sm:gap-1 sm:px-2.5',
              combo >= 5 ? 'bg-ok-soft text-ok' : 'bg-primary-soft text-primary',
            )}
          >
            <Flame size={12} className="shrink-0" /> {combo}
            <span className="hidden sm:inline">连对</span>
          </div>
        )}
        {isMemorize && (
          <Button
            size="sm"
            variant={compactMemorize ? 'primary' : 'soft'}
            icon={<Sparkles size={14} />}
            onClick={() => setCompactMemorize((v) => !v)}
          >
            速背
          </Button>
        )}
        {!getPlatform().isTouch && (
          <IconButton title="快捷键 (?)" onClick={() => setShowHelp((v) => !v)} className="hidden sm:inline-flex">
            <CircleHelp size={18} />
          </IconButton>
        )}
        <IconButton
          title={prefs.focusMode ? '退出沉浸模式' : '沉浸模式'}
          onClick={() => setPrefs({ focusMode: !prefs.focusMode })}
          className="hidden md:inline-flex"
        >
          {prefs.focusMode ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
        </IconButton>
        <IconButton title="答题卡 (G)" onClick={() => setCardOpen((v) => !v)}>
          <LayoutGrid size={17} />
        </IconButton>
        {isExam ? (
          <Button variant="primary" size="sm" className="shrink-0" onClick={() => finish(false)}>
            交卷
          </Button>
        ) : (
          <Button size="sm" className="shrink-0" variant={allDone ? 'primary' : 'secondary'} onClick={() => finish(false)}>
            <span className="sm:hidden">完成</span>
            <span className="hidden sm:inline">{isMemorize ? '结束背题' : '结束并查看结果'}</span>
          </Button>
        )}
      </header>

      <div className="relative h-1 bg-surface2">
        <div className="h-full bg-primary transition-all duration-500 ease-out" style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} />
      </div>

      <div className="relative flex min-h-0 flex-1">
        {/* 题目区 + 移动端左右滑动切题 */}
        <div
          className="flex min-w-0 flex-1 flex-col"
          onTouchStart={(e) => {
            if (e.touches.length !== 1 || shouldIgnoreSwipe(e.target, e.currentTarget)) {
              touchStart.current = null;
              return;
            }
            touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          }}
          onTouchEnd={(e) => {
            if (!touchStart.current || paused || editing) return;
            const dx = e.changedTouches[0].clientX - touchStart.current.x;
            const dy = e.changedTouches[0].clientY - touchStart.current.y;
            touchStart.current = null;
            if (window.getSelection?.()?.toString().trim()) return;
            if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) {
              triggerFeedback('tap');
              if (dx < 0) {
                if (idx < total - 1) goTo(idx + 1);
                else toast('已经是最后一题');
              } else {
                if (idx > 0) goTo(idx - 1);
                else toast('已经是第一题');
              }
            }
          }}
        >
          <div ref={scrollAreaRef} className="min-h-0 flex-1 overflow-y-auto">
          {paused ? (
            <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-warn-soft text-warn">
                <Pause size={28} />
              </div>
              <div className="text-lg font-semibold">已暂停</div>
              <Button variant="primary" icon={<Play size={16} />} onClick={togglePause}>
                继续考试
              </Button>
            </div>
          ) : (
            <div className="mx-auto min-h-full bg-surface px-5 py-5 sm:min-h-0 sm:bg-transparent sm:px-6 sm:py-7" style={{ maxWidth: prefs.contentWidth }}>
              {showHelp && <ShortcutHelp onClose={() => setShowHelp(false)} />}
              <div className="sm:rounded-2xl sm:border sm:border-line/80 sm:bg-surface sm:p-7">

              {(s.unsure[qid] || (!isExam && (stat?.inWrongBook || q.tags.length > 0))) && (
                <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">
                  {s.unsure[qid] && <Badge tone="warn">不确定</Badge>}
                  {!isExam && stat?.inWrongBook && <Badge tone="bad">错题</Badge>}
                  {!isExam &&
                    q.tags.slice(0, 4).map((t) => (
                      <span key={t}>#{t}</span>
                    ))}
                </div>
              )}

              <QuestionView
                key={qid}
                question={q}
                parent={parent}
                order={s.optionOrders[qid]}
                response={response}
                onChange={setAnswer}
                reveal={reveal}
                slideDir={slideDir}
                focusedIndex={focusedOpt}
                compactMemorize={isMemorize && compactMemorize}
                analysisDefaultOpen={curGrade ? !curGrade.correct : true}
                eliminated={elimSet}
                onToggleEliminate={handleToggleEliminate}
                selfGrade={s.selfGrades[qid] ?? null}
                onSelfGrade={!isMemorize && !isExam ? onSelfGrade : undefined}
                gradingRules={rules}
                celebrate={!isExam && !isMemorize && !prefs.reduceMotion}
                index={idx}
                fontSize={prefs.fontSize}
              />

              {curGrade && curGrade.correct !== null && (
                <div
                  className={cx(
                    'animate-expand-in relative mt-5 overflow-hidden rounded-xl border border-l-4 px-4 py-3 text-sm tabular-nums',
                    curGrade.correct
                      ? 'border-ok/25 border-l-ok bg-ok-soft/90 text-ok'
                      : curGrade.ratio > 0
                        ? 'border-warn/25 border-l-warn bg-warn-soft/90 text-warn'
                        : 'border-bad/25 border-l-bad bg-bad-soft/90 text-bad',
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {curGrade.correct ? (
                      <CheckCircle2 size={17} className="shrink-0" />
                    ) : curGrade.ratio > 0 ? (
                      <AlertCircle size={17} className="shrink-0" />
                    ) : (
                      <XCircle size={17} className="shrink-0" />
                    )}
                    <span className="font-semibold">
                      {curGrade.correct ? '回答正确' : curGrade.ratio > 0 ? `部分正确（${Math.round(curGrade.ratio * 100)}%）` : '回答错误'}
                    </span>
                    {curGrade.correct && combo >= 2 && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-ok/15 px-2 py-0.5 text-xs font-semibold text-ok">
                        <Flame size={12} /> 连对 {combo} 题
                      </span>
                    )}
                    {graduatedQid === qid ? (
                      <span className="rounded-full bg-ok px-2 py-0.5 text-xs font-semibold text-white">已移出错题本</span>
                    ) : (
                      stat?.inWrongBook && (
                        <span className="rounded-full bg-surface/80 px-2 py-0.5 text-xs font-medium text-muted">
                          错题攻坚 {Math.min(stat.streak, rules.wrongRemoveStreak)}/{rules.wrongRemoveStreak}
                        </span>
                      )
                    )}
                    {!curGrade.correct && q.type !== 'subjective' && q.type !== 'fill' && (
                      <span className="text-xs font-medium text-fg/80 sm:text-sm">正确答案：{answerLabel(q, s.optionOrders[qid])}</span>
                    )}
                    <span className="ml-auto flex items-center gap-2 text-xs font-normal opacity-80">
                      {s.timeSpent[qid] ? <span>{formatDuration(s.timeSpent[qid] / 1000)}</span> : null}
                      {autoNextPending && (
                        <button
                          type="button"
                          onClick={clearAutoNext}
                          className="rounded-md bg-surface/80 px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface"
                        >
                          留在本题
                        </button>
                      )}
                    </span>
                  </div>
                  {autoNextPending && <div className="auto-next-bar absolute inset-x-0 bottom-0 h-0.5 bg-ok" />}
                </div>
              )}

              {reveal && !isMemorize && <NotePanel key={`note-${qid}`} questionId={qid} bankId={q.bankId} note={stat?.note ?? ''} />}

              {reveal && !isMemorize && history && history.length > 1 && <HistoryPanel attempts={history} />}
              </div>
            </div>
          )}
          </div>

          {/* 底部贴合式操作栏（桌面端 Fluent 贴边条 / 移动端拇指吸底栏） */}
          {!paused && (
            <footer className="no-print pb-safe shrink-0 border-t border-line/80 bg-surface px-4 py-2.5 shadow-[0_-1px_3px_rgba(15,23,42,0.04)] sm:px-6">
              <div className="mx-auto flex items-center gap-1.5 sm:gap-2" style={{ maxWidth: prefs.contentWidth }}>
                <Button size="sm" icon={<ChevronLeft size={16} />} onClick={() => goTo(idx - 1)} disabled={idx === 0} className="h-10 sm:h-9">
                  <span className="hidden sm:inline">上一题</span>
                </Button>
                <IconButton title={stat?.starred ? '取消收藏 (S)' : '收藏 (S)'} onClick={handleToggleStar} className="h-10 w-10 sm:h-9 sm:w-9">
                  <Star key={stat?.starred ? 'starred' : 'unstarred'} size={17} className={stat?.starred ? 'fill-warn text-warn' : ''} />
                </IconButton>
                {!isMemorize && (
                  <Button
                    size="sm"
                    variant={s.unsure[qid] ? 'soft' : 'ghost'}
                    onClick={toggleUnsure}
                    title="猜的 / 不牢固：答对也不计入连对出队 (U)"
                    className="h-10 sm:h-9"
                  >
                    {s.unsure[qid] ? '不确定' : '存疑'}
                  </Button>
                )}
                <IconButton title="原地编辑本题 (E)" onClick={() => setEditing(true)} className="hidden h-9 w-9 sm:inline-flex">
                  <Pencil size={16} />
                </IconButton>
                {submitted && !isExam && (
                  <IconButton title="重做本题 (R)" onClick={redo} className="h-10 w-10 sm:h-9 sm:w-9">
                    <RotateCcw size={16} />
                  </IconButton>
                )}
                <div className="ml-auto flex flex-1 justify-end gap-2 sm:flex-none">
                  {!isExam && !isMemorize && !submitted && (
                    <Button variant="primary" onClick={() => submit()} className="h-10 min-w-[96px] flex-1 max-w-[160px] px-4 sm:h-9 sm:min-w-0 sm:flex-none">
                      {q.type === 'subjective' ? '看答案' : '提交'}
                      <span className="hidden sm:inline-flex">
                        <Kbd>Enter</Kbd>
                      </span>
                    </Button>
                  )}
                  {idx < total - 1 ? (
                    <Button
                      variant={reveal || isExam ? 'primary' : 'secondary'}
                      onClick={() => goTo(idx + 1)}
                      className={cx('h-10 px-3 sm:h-9 sm:px-4', (reveal || isExam) && 'min-w-[104px] flex-1 max-w-[160px] sm:min-w-0 sm:flex-none')}
                    >
                      <span className={cx(!reveal && !isExam && 'hidden sm:inline')}>下一题</span> <ChevronRight size={16} />
                    </Button>
                  ) : (
                    <Button variant="primary" onClick={() => finish(false)} className="h-10 min-w-[96px] flex-1 max-w-[160px] px-4 sm:h-9 sm:min-w-0 sm:flex-none">
                      {isExam ? '交卷' : isMemorize ? '完成' : '查看结果'}
                    </Button>
                  )}
                </div>
              </div>
            </footer>
          )}
        </div>

        {/* 答题卡：桌面端右侧常驻栏，移动端底部原生 Sheet 抽屉 */}
        {cardOpen && (
          <>
            <div className="no-print fixed inset-0 z-30 bg-black/40 backdrop-blur-[1px] lg:hidden" onClick={() => setCardOpen(false)} />
            <aside className="no-print animate-sheet-up lg:animate-panel-in pb-safe fixed inset-x-0 bottom-0 z-40 max-h-[70dvh] shrink-0 overflow-y-auto rounded-t-2xl border-t border-line bg-surface px-5 py-4 shadow-xl lg:static lg:z-auto lg:max-h-none lg:w-64 lg:rounded-none lg:border-l lg:border-t-0 lg:bg-bg/50 lg:p-4 lg:shadow-none">
              <div className="mb-2 flex justify-center lg:hidden">
                <span className="h-1 w-9 rounded-full bg-line" />
              </div>
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="text-sm font-semibold tabular-nums">答题卡（{doneCount}/{total}）</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="缩小字号"
                    onClick={() => {
                      triggerFeedback('tap');
                      setPrefs({ fontSize: Math.max(13, prefs.fontSize - 1) });
                    }}
                    className="rounded-md border border-line px-1.5 py-0.5 text-[11px] font-medium text-muted hover:bg-surface2 hover:text-fg"
                  >
                    A-
                  </button>
                  <span className="w-7 text-center text-[11px] text-muted tabular-nums">{prefs.fontSize}</span>
                  <button
                    type="button"
                    title="放大字号"
                    onClick={() => {
                      triggerFeedback('tap');
                      setPrefs({ fontSize: Math.min(22, prefs.fontSize + 1) });
                    }}
                    className="rounded-md border border-line px-1.5 py-0.5 text-[11px] font-medium text-muted hover:bg-surface2 hover:text-fg"
                  >
                    A+
                  </button>
                  <IconButton title="收起" className="ml-1 h-6 w-6" onClick={() => setCardOpen(false)}>
                    <X size={14} />
                  </IconButton>
                </div>
              </div>
              {!isExam && !isMemorize && doneCount > 0 && (
                <div className="mb-3 grid grid-cols-3 gap-1.5 text-center text-[11px] tabular-nums">
                  <div className="rounded-lg bg-ok-soft/70 py-1 font-medium text-ok">
                    对 {s.questionIds.filter((id) => statusOf(id) === 'ok').length}
                  </div>
                  <div className="rounded-lg bg-bad-soft/70 py-1 font-medium text-bad">
                    错 {s.questionIds.filter((id) => statusOf(id) === 'bad').length}
                  </div>
                  <div className="rounded-lg bg-surface2 py-1 font-medium text-muted">
                    剩 {total - doneCount}
                  </div>
                </div>
              )}
              <div className="mb-3 flex gap-1 rounded-theme bg-surface2 p-0.5 text-[11px]">
                {([
                  ['all', '全部'],
                  ['todo', '未答'],
                  ['flagged', isExam ? '存疑' : '错/疑'],
                ] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setCardFilter(k)}
                    className={cx(
                      'flex-1 rounded-md py-1 font-medium transition-colors',
                      cardFilter === k ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            <div className="grid grid-cols-6 gap-2 lg:grid-cols-5 lg:gap-1.5">
              {s.questionIds.map((id, i) => {
                const st = statusOf(id);
                if (cardFilter === 'todo' && st !== 'none') return null;
                if (cardFilter === 'flagged' && st !== 'bad' && st !== 'partial' && !s.unsure[id]) return null;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      goTo(i);
                      if (window.innerWidth < 1024) setCardOpen(false);
                    }}
                    className={cx(
                      'relative flex h-10 items-center justify-center rounded-xl border text-xs font-semibold tabular-nums transition-colors lg:h-9 lg:rounded-md',
                      i === idx && 'ring-2 ring-primary ring-offset-1 ring-offset-surface',
                      st === 'ok' && 'border-ok bg-ok text-white',
                      st === 'bad' && 'border-bad bg-bad text-white',
                      st === 'partial' && 'border-warn bg-warn text-white',
                      st === 'pending' && 'border-warn bg-warn-soft text-warn',
                      st === 'answered' && 'border-primary bg-primary-soft text-primary',
                      st === 'none' && 'border-line hover:bg-surface2',
                    )}
                  >
                    {i + 1}
                    {s.unsure[id] && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-warn" />}
                  </button>
                );
              })}
            </div>
            <div className="mt-4 space-y-1 text-[11px] text-muted">
              {isExam || isMemorize ? (
                <Legend items={[['bg-primary-soft border-primary', '已作答'], ['border-line', '未作答'], ['bg-warn', '标记不确定（角标）']]} />
              ) : (
                <Legend items={[['bg-ok', '正确'], ['bg-bad', '错误'], ['bg-warn', '部分正确'], ['bg-warn-soft border-warn', '待自评'], ['border-line', '未做']]} />
              )}
            </div>
            </aside>
          </>
        )}
      </div>

      <QuestionEditor open={editing} onClose={() => setEditing(false)} bankId={q.bankId} questionId={qid} />
    </div>
  );
}

function Legend({ items }: { items: [string, string][] }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {items.map(([cls, label]) => (
        <span key={label} className="flex items-center gap-1">
          <span className={cx('inline-block h-3 w-3 rounded-sm border', cls)} /> {label}
        </span>
      ))}
    </div>
  );
}

function NotePanel({ questionId, bankId, note }: { questionId: string; bankId: string; note: string }) {
  const [open, setOpen] = useState(!!note);
  const [wantFocus, setWantFocus] = useState(false);
  const [text, setText] = useState(note);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  const savedRef = useRef(note);
  textRef.current = text;

  useEffect(() => {
    if (note !== savedRef.current) {
      setText(note);
      savedRef.current = note;
      setSaveState('idle');
    }
  }, [note]);

  useEffect(() => {
    const onFocusNote = () => {
      setOpen(true);
      setWantFocus(true);
    };
    window.addEventListener('focus-question-note', onFocusNote);
    return () => window.removeEventListener('focus-question-note', onFocusNote);
  }, []);

  useEffect(() => {
    if (open && wantFocus) {
      textareaRef.current?.focus();
      setWantFocus(false);
    }
  }, [open, wantFocus]);

  useEffect(() => {
    if (text === savedRef.current) return;
    setSaveState('saving');
    const t = window.setTimeout(async () => {
      savedRef.current = text;
      await saveNote(questionId, bankId, text);
      setSaveState('saved');
    }, 600);
    return () => window.clearTimeout(t);
  }, [text, questionId, bankId]);

  // 切题或卸载时自动落盘未失焦的笔记，避免键盘切题丢失输入
  useEffect(() => {
    return () => {
      if (textRef.current !== savedRef.current) {
        saveNote(questionId, bankId, textRef.current);
      }
    };
  }, [questionId, bankId]);

  if (!open) {
    return (
      <button
        type="button"
        className="mt-4 flex items-center gap-1.5 text-sm text-muted hover:text-fg"
        onClick={() => {
          setOpen(true);
          setWantFocus(true);
        }}
      >
        <StickyNote size={15} /> 记笔记 / 记忆口诀
      </button>
    );
  }
  return (
    <div className="mt-4">
      <div className="mb-1.5 flex items-center justify-between text-sm font-medium text-muted">
        <span className="flex items-center gap-1.5">
          <StickyNote size={15} /> 我的笔记
        </span>
        {saveState === 'saving' && <span className="text-xs font-normal text-muted">保存中…</span>}
        {saveState === 'saved' && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-ok">
            <Check size={12} /> 已保存
          </span>
        )}
      </div>
      <Textarea
        ref={textareaRef}
        rows={3}
        value={text}
        placeholder="记录笔记或口诀（自动保存）"
        onChange={(e) => setText(e.target.value)}
        onBlur={async () => {
          if (text !== savedRef.current) {
            savedRef.current = text;
            await saveNote(questionId, bankId, text);
            setSaveState('saved');
          }
        }}
      />
    </div>
  );
}

function HistoryPanel({ attempts }: { attempts: Attempt[] }) {
  const [open, setOpen] = useState(false);
  const graded = attempts.filter((a) => a.kind !== 'memorize');
  return (
    <div className="mt-4">
      <button type="button" className="flex items-center gap-1.5 text-sm text-muted hover:text-fg" onClick={() => setOpen((v) => !v)}>
        <History size={15} /> 历次作答（{graded.length} 次）
        <span className="ml-1 flex gap-0.5">
          {graded
            .slice(0, 12)
            .reverse()
            .map((a) => (
              <span key={a.id} className={cx('inline-block h-2.5 w-2.5 rounded-full', a.correct === null ? 'bg-line' : a.correct ? (a.unsure ? 'bg-warn' : 'bg-ok') : 'bg-bad')} />
            ))}
        </span>
      </button>
      {open && (
        <div className="mt-2 space-y-1.5">
          {graded.map((a) => {
            const snap = a.snapshot;
            let resp = a.response.join('；');
            if (snap.type === 'single' || snap.type === 'multiple')
              resp = a.response
                .map((r) => snap.options.findIndex((o) => o.id === r))
                .filter((i) => i >= 0)
                .map((i) => String.fromCharCode(65 + i))
                .join('');
            if (snap.type === 'judge') resp = a.response[0] === 'true' ? '√' : a.response[0] === 'false' ? '×' : '';
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-theme bg-surface2 px-3 py-1.5 text-xs">
                <span className="shrink-0 text-muted tabular-nums">{new Date(a.createdAt).toLocaleString()}</span>
                <Badge tone={a.correct === null ? 'default' : a.correct ? 'ok' : 'bad'}>{a.correct === null ? '未评' : a.correct ? '对' : '错'}</Badge>
                {a.unsure && <Badge tone="warn">不确定</Badge>}
                <span className="min-w-0 flex-1 truncate">作答：{resp || '（空）'}</span>
                <span className="text-muted">{a.durationMs ? formatDuration(a.durationMs / 1000) : ''}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ShortcutHelp({ onClose }: { onClose?: () => void }) {
  const mod = getPlatform().modKey;
  const rows: [string, string][] = [
    ['↑ / ↓', '上下移动高亮选项（单选 / 多选 / 判断）'],
    ['Enter', '确认选中并提交 / 下一题（填空框内也可用）'],
    ['空格', '勾选 / 取消高亮选项（多选）；提交后下一题'],
    ['1-9 / A-D', '直接选择选项（判断题 1=对 2=错；主观题 1-3 自评）'],
    [`${mod} + Enter`, '在简答输入框中提交'],
    ['← / →', '上一题 / 下一题'],
    ['S', '收藏 / 取消收藏'],
    ['U', '标记“不确定 / 猜的”'],
    ['E', '原地编辑本题'],
    ['R', '重做本题'],
    ['G', '显示 / 隐藏答题卡'],
    ['F', '切换沉浸模式（隐藏侧边栏）'],
    ['+ / -', '放大 / 缩小刷题字号'],
    ['P', '模拟考试暂停 / 继续计时'],
    ['右键选项', '排除法：划掉 / 恢复'],
    [`${mod === '⌘' ? '⌘K' : 'Ctrl + K'} / /`, '全局跨库搜索'],
    ['Alt + 1~5', '快速切换主导航页面'],
    ['Esc', '关闭弹窗'],
  ];
  return (
    <div className="mb-6 rounded-theme border border-line bg-surface p-4">
      <div className="mb-2 flex items-center justify-between text-sm font-semibold">
        键盘快捷键
        {onClose && (
          <IconButton title="关闭" className="h-6 w-6" onClick={onClose}>
            <X size={14} />
          </IconButton>
        )}
      </div>
      <div className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        {rows.map(([k, d]) => (
          <div key={k} className="flex items-center gap-2">
            <Kbd>{k}</Kbd>
            <span className="text-muted">{d}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
