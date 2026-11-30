import { db } from './schema';
import type { PaperItem, Question, Session, SessionKind } from './types';
import { buildOptionOrders, selectQuestions, type PracticeFilter } from '../core/session';
import { now, uid } from '../core/id';
import { saveSession } from './repo';

function baseSession(bankId: string, kind: SessionKind, title: string, questionIds: string[], optionOrders: Record<string, string[]>): Session {
  const t = now();
  return {
    id: uid(),
    bankId,
    kind,
    title,
    paperId: null,
    round: 1,
    questionIds,
    optionOrders,
    answers: {},
    submitted: {},
    selfGrades: {},
    unsure: {},
    timeSpent: {},
    scores: {},
    current: 0,
    status: 'active',
    durationMin: 0,
    elapsedSec: 0,
    startedAt: t,
    finishedAt: null,
    result: null,
    updatedAt: t,
  };
}

/** 按筛选条件开始练习 / 背题 / 随机组卷模考 */
export async function startFilteredSession(
  bankId: string,
  kind: SessionKind,
  filter: PracticeFilter,
  opts: { title: string; shuffleOptions: boolean; durationMin?: number },
): Promise<Session | null> {
  const [questions, chapters, stats] = await Promise.all([
    db.questions.where('bankId').equals(bankId).toArray(),
    db.chapters.where('bankId').equals(bankId).toArray(),
    db.stats.where('bankId').equals(bankId).toArray(),
  ]);
  const ids = selectQuestions(questions, chapters, new Map(stats.map((s) => [s.questionId, s])), filter);
  if (ids.length === 0) return null;
  const qmap = new Map(questions.map((q) => [q.id, q]));
  const picked = ids.map((id) => qmap.get(id)!).filter(Boolean);
  const s = baseSession(bankId, kind, opts.title, ids, buildOptionOrders(picked, opts.shuffleOptions && kind !== 'memorize'));
  if (kind === 'exam') {
    s.durationMin = opts.durationMin ?? 0;
    s.scores = Object.fromEntries(ids.map((id) => [id, 1]));
  }
  await saveSession(s);
  return s;
}

/** 指定题目 id 列表开始（错题本 / 收藏夹 / 到期复习） */
export async function startListSession(bankId: string, ids: string[], title: string, shuffleOptions: boolean, kind: SessionKind = 'practice') {
  const qs = (await db.questions.bulkGet(ids)).filter((q): q is Question => !!q && q.type !== 'material');
  if (!qs.length) return null;
  const s = baseSession(bankId, kind, title, qs.map((q) => q.id), buildOptionOrders(qs, shuffleOptions && kind !== 'memorize'));
  await saveSession(s);
  return s;
}

/** 套卷模考：同一套卷可多轮重刷，轮次递增（§9-7） */
export async function startPaperExam(paperId: string, shuffleOptions: boolean): Promise<Session | null> {
  const paper = await db.papers.get(paperId);
  if (!paper) return null;
  const qs = (await db.questions.bulkGet(paper.items.map((i) => i.questionId))).filter((q): q is Question => !!q && q.type !== 'material');
  if (!qs.length) return null;
  const prev = await db.sessions.where('paperId').equals(paperId).toArray();
  const active = prev.find((p) => p.status === 'active');
  if (active) {
    const alive = (await db.questions.bulkGet(active.questionIds)).some((q) => !!q);
    if (alive) return active;
    await db.sessions.delete(active.id);
  }
  const maxRound = prev.reduce((m, p) => Math.max(m, p.round || 0), 0);
  const s = baseSession(paper.bankId, 'exam', paper.name, qs.map((q) => q.id), buildOptionOrders(qs, shuffleOptions));
  s.paperId = paperId;
  s.round = maxRound + 1;
  s.durationMin = paper.durationMin;
  const scoreOf = new Map<string, number>(paper.items.map((i: PaperItem) => [i.questionId, i.score]));
  s.scores = Object.fromEntries(qs.map((q) => [q.id, scoreOf.get(q.id) ?? 1]));
  await saveSession(s);
  return s;
}
