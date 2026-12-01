import type { GradingRules, Question, Session, SessionResult } from '../db/types';
import { grade, type GradeResult } from './grading';

/**
 * 计算会话成绩。
 * - 模考：未作答按 0 分计；主观题未自评计入 pending
 * - 练习：仅统计已提交的题，未提交计入 pending
 */
export function computeResult(
  s: Session,
  qmap: Map<string, Question>,
  rules: GradingRules,
): { result: SessionResult; per: Record<string, GradeResult | null> } {
  let score = 0;
  let fullScore = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let pendingCount = 0;
  const per: Record<string, GradeResult | null> = {};
  for (const id of s.questionIds) {
    const q = qmap.get(id);
    if (!q) continue;
    const full = s.kind === 'exam' ? (s.scores[id] ?? 1) : 1;
    fullScore += full;
    if (s.kind !== 'exam' && !s.submitted[id]) {
      per[id] = null;
      pendingCount++;
      continue;
    }
    const g = grade(q, s.answers[id] ?? [], rules, s.selfGrades[id]);
    per[id] = g;
    if (g.correct === null) {
      pendingCount++;
      continue;
    }
    score += g.ratio * full;
    if (g.correct) correctCount++;
    else wrongCount++;
  }
  return {
    result: {
      score: Math.round(score * 100) / 100,
      fullScore: Math.round(fullScore * 100) / 100,
      correctCount,
      wrongCount,
      pendingCount,
    },
    per,
  };
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}
