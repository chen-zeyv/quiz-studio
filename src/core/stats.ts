import type { Attempt, QuestionStat, Session } from '../db/types';

const DAY_MS = 86400_000;

/**
 * 根据作答记录重放推导统计（总数/正确数/连对/是否在错题本/间隔重复排期）。
 * 跨设备合并作答日志后重新推导，保证统计一致（§9-1）。
 *
 * 规则：
 * - 答错（correct === false）→ 进入错题本，连对清零，重置复习间隔为 1 天
 * - 答对且未标“不牢固” → 连对 +1；连对达到阈值后移出错题本；按 SM-2 延长下次复习间隔
 * - 答对但标了“不牢固” → 不计入连对（防假掌握），且若不在错题本则加入，保守延长间隔
 * - 若用户手动移出错题本（wrongDismissedAt），早于该时间的错题记录不再将其拉回错题本
 * - 主观题未自评（correct === null）→ 不影响
 * - 背题模式记录不计入
 */
export function deriveStats(
  attempts: Attempt[],
  removeStreak: number,
  wrongDismissedAt = 0,
): Pick<
  QuestionStat,
  'total' | 'correct' | 'streak' | 'inWrongBook' | 'lastAttemptAt' | 'nextReviewAt' | 'reviewIntervalDays' | 'easeFactor'
> {
  const sorted = attempts.filter((a) => a.kind !== 'memorize').sort((a, b) => a.createdAt - b.createdAt);
  let total = 0;
  let correct = 0;
  let streak = 0;
  let inWrongBook = false;
  let lastAttemptAt = 0;
  let easeFactor = 2.5;
  let reviewIntervalDays = 0;
  let nextReviewAt = 0;
  let srsReps = 0;
  let lastSrsDay = '';
  let dismissedApplied = wrongDismissedAt <= 0;

  const localDayKey = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  for (const a of sorted) {
    if (!dismissedApplied && a.createdAt > wrongDismissedAt) {
      inWrongBook = false;
      dismissedApplied = true;
    }
    lastAttemptAt = Math.max(lastAttemptAt, a.createdAt);
    if (a.correct === null) continue;
    total++;
    const day = localDayKey(a.createdAt);
    if (a.correct && !a.unsure) {
      correct++;
      streak++;
      if (inWrongBook && streak >= Math.max(1, removeStreak)) inWrongBook = false;
      // 同一自然日内多次答对不重复递增复习阶段，防止当天连刷 3 遍间隔直接膨胀到 8 天
      if (srsReps === 0 || day !== lastSrsDay) {
        srsReps++;
        if (srsReps === 1) reviewIntervalDays = 1;
        else if (srsReps === 2) reviewIntervalDays = 3;
        else reviewIntervalDays = Math.min(180, Math.max(1, Math.round(reviewIntervalDays * easeFactor)));
        easeFactor = Math.min(3.0, Math.round((easeFactor + 0.1) * 100) / 100);
        lastSrsDay = day;
      }
    } else if (a.correct && a.unsure) {
      correct++;
      streak = 0;
      inWrongBook = true;
      srsReps = Math.max(1, srsReps);
      reviewIntervalDays = srsReps <= 1 ? 1 : Math.max(1, Math.round(reviewIntervalDays * 1.2));
      easeFactor = Math.max(1.3, Math.round((easeFactor - 0.14) * 100) / 100);
      lastSrsDay = day;
    } else {
      streak = 0;
      inWrongBook = true;
      srsReps = 0;
      reviewIntervalDays = 1;
      easeFactor = Math.max(1.3, Math.round((easeFactor - 0.2) * 100) / 100);
      lastSrsDay = '';
    }
    nextReviewAt = a.createdAt + reviewIntervalDays * DAY_MS;
  }

  if (!dismissedApplied) {
    inWrongBook = false;
  }

  return { total, correct, streak, inWrongBook, lastAttemptAt, nextReviewAt, reviewIntervalDays, easeFactor };
}

export function isReviewDue(stat: Pick<QuestionStat, 'nextReviewAt'> | undefined, nowMs = Date.now()): boolean {
  return !!stat?.nextReviewAt && stat.nextReviewAt > 0 && stat.nextReviewAt <= nowMs;
}

export interface DayActivity {
  date: string;
  label: string;
  count: number;
}

export interface StudyOverview {
  todayCount: number;
  todayCorrect: number;
  streakDays: number;
  dueCount: number;
  last7Days: DayActivity[];
}

/** 首页学习看板统计：今日题量、今日正确率、连续学习天数、到期复习题数及近 7 天打卡 */
export function computeStudyOverview(attempts: Attempt[], stats: QuestionStat[], nowMs = Date.now()): StudyOverview {
  const dayKey = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const todayStr = dayKey(nowMs);
  let todayCount = 0;
  let todayCorrect = 0;
  const countByDay = new Map<string, number>();

  for (const a of attempts) {
    if (a.kind === 'memorize' || a.correct === null) continue;
    const k = dayKey(a.createdAt);
    countByDay.set(k, (countByDay.get(k) ?? 0) + 1);
    if (k === todayStr) {
      todayCount++;
      if (a.correct) todayCorrect++;
    }
  }

  let streakDays = 0;
  const cursor = new Date(nowMs);
  cursor.setHours(12, 0, 0, 0);
  // 若今天尚未刷题，允许从昨天开始计算连续学习天数
  if (!countByDay.has(dayKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (countByDay.has(dayKey(cursor.getTime()))) {
    streakDays++;
    cursor.setDate(cursor.getDate() - 1);
  }

  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  const last7Days: DayActivity[] = [];
  const d7 = new Date(nowMs);
  d7.setHours(12, 0, 0, 0);
  d7.setDate(d7.getDate() - 6);
  for (let i = 0; i < 7; i++) {
    const date = dayKey(d7.getTime());
    last7Days.push({ date, label: i === 6 ? '今' : WEEK[d7.getDay()], count: countByDay.get(date) ?? 0 });
    d7.setDate(d7.getDate() + 1);
  }

  let dueCount = 0;
  for (const s of stats) {
    if (isReviewDue(s, nowMs)) dueCount++;
  }

  return { todayCount, todayCorrect, streakDays, dueCount, last7Days };
}

export interface DailyTrendPoint {
  date: string;
  label: string;
  count: number;
  correct: number;
  accuracy: number;
}

export interface ExamTrendPoint {
  id: string;
  title: string;
  dateLabel: string;
  score: number;
  fullScore: number;
  pct: number;
  round: number;
}

export interface ProgressTrend {
  daily: DailyTrendPoint[];
  exams: ExamTrendPoint[];
  totalAnswered: number;
  recentAcc: number | null;
  prevAcc: number | null;
  /** 近 7 天正确率相对前 7 天的变化（百分点，可正可负） */
  accDelta: number | null;
  bestExamPct: number | null;
}

/** 计算动态进步分析数据：按天正确率/题量曲线、模考成绩曲线与近 7 天进步对比 */
export function computeProgressTrend(
  attempts: Attempt[],
  sessions: Session[],
  days = 14,
  nowMs = Date.now(),
): ProgressTrend {
  const dayKey = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const shortLabel = (ts: number) => {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  };

  const cutoff = nowMs - Math.max(1, days) * DAY_MS;
  const recent7Start = nowMs - 7 * DAY_MS;
  const prev7Start = nowMs - 14 * DAY_MS;

  const byDay = new Map<string, { ts: number; count: number; correct: number }>();
  let totalAnswered = 0;
  let recentTotal = 0;
  let recentCorrect = 0;
  let prevTotal = 0;
  let prevCorrect = 0;

  for (const a of attempts) {
    if (a.kind === 'memorize' || a.correct === null) continue;
    if (a.createdAt >= cutoff) {
      totalAnswered++;
      const k = dayKey(a.createdAt);
      const cur = byDay.get(k) ?? { ts: a.createdAt, count: 0, correct: 0 };
      cur.count++;
      if (a.correct) cur.correct++;
      byDay.set(k, cur);
    }
    if (a.createdAt >= recent7Start) {
      recentTotal++;
      if (a.correct) recentCorrect++;
    } else if (a.createdAt >= prev7Start) {
      prevTotal++;
      if (a.correct) prevCorrect++;
    }
  }

  const daily: DailyTrendPoint[] = Array.from(byDay.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, v]) => ({
      date,
      label: shortLabel(v.ts),
      count: v.count,
      correct: v.correct,
      accuracy: Math.round((v.correct / v.count) * 100),
    }));

  const exams: ExamTrendPoint[] = sessions
    .filter((s) => s.kind === 'exam' && s.status === 'finished' && s.result && s.result.fullScore > 0)
    .sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt))
    .slice(-20)
    .map((s) => {
      const ts = s.finishedAt ?? s.startedAt;
      const pct = Math.round((s.result!.score / s.result!.fullScore) * 100);
      return {
        id: s.id,
        title: s.title,
        dateLabel: shortLabel(ts),
        score: +s.result!.score.toFixed(1),
        fullScore: s.result!.fullScore,
        pct,
        round: s.round,
      };
    });

  const recentAcc = recentTotal > 0 ? Math.round((recentCorrect / recentTotal) * 100) : null;
  const prevAcc = prevTotal > 0 ? Math.round((prevCorrect / prevTotal) * 100) : null;
  const accDelta = recentAcc !== null && prevAcc !== null ? recentAcc - prevAcc : null;
  const bestExamPct = exams.length > 0 ? Math.max(...exams.map((e) => e.pct)) : null;

  return { daily, exams, totalAnswered, recentAcc, prevAcc, accDelta, bestExamPct };
}

export function emptyStat(questionId: string, bankId: string): QuestionStat {
  return {
    questionId,
    bankId,
    total: 0,
    correct: 0,
    streak: 0,
    inWrongBook: false,
    wrongDismissedAt: 0,
    lastAttemptAt: 0,
    nextReviewAt: 0,
    reviewIntervalDays: 0,
    easeFactor: 2.5,
    starred: false,
    note: '',
    updatedAt: 0,
  };
}
