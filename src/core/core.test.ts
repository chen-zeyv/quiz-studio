import { describe, expect, it } from 'vitest';
import { grade, gradeFillBlanks, normalizeFill } from './grading';
import { DEFAULT_GRADING, type Question, type QuestionStat, type Tombstone } from '../db/types';
import { shouldLockOrder } from './shuffle';
import { computeProgressTrend, computeStudyOverview, deriveStats, emptyStat } from './stats';
import { appendMissing, mergeByUpdatedAt, mergeQuestionStats, mergeTombstones } from './merge';
import { buildChapterTree, chapterOrderIndex, selectQuestions } from './session';
import { computeResult } from './result';
import type { Attempt, Session } from '../db/types';

const q = (over: Partial<Question>): Question => ({
  id: 'q',
  bankId: 'b',
  chapterId: null,
  parentId: null,
  type: 'single',
  stem: '',
  options: [
    { id: 'a', text: 'A' },
    { id: 'b', text: 'B' },
    { id: 'c', text: 'C' },
    { id: 'd', text: 'D' },
  ],
  answer: ['b'],
  analysis: '',
  tags: [],
  difficulty: 3,
  allowShuffle: true,
  version: 1,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe('grading', () => {
  it('single / judge including empty answer returns null', () => {
    expect(grade(q({}), ['b'], DEFAULT_GRADING)).toEqual({ correct: true, ratio: 1 });
    expect(grade(q({}), ['a'], DEFAULT_GRADING).correct).toBe(false);
    expect(grade(q({ type: 'judge', answer: ['false'] }), ['false'], DEFAULT_GRADING).correct).toBe(true);
    expect(grade(q({ type: 'single', answer: [] }), ['a'], DEFAULT_GRADING)).toEqual({ correct: null, ratio: 0 });
    expect(grade(q({ type: 'judge', answer: [] }), ['true'], DEFAULT_GRADING)).toEqual({ correct: null, ratio: 0 });
  });

  it('multiple: strict / proportional / fixed, wrong pick gives 0, empty answer returns null', () => {
    const m = q({ type: 'multiple', answer: ['a', 'b', 'd'] });
    expect(grade(m, ['a', 'b', 'd'], DEFAULT_GRADING)).toEqual({ correct: true, ratio: 1 });
    expect(grade(m, ['a', 'b'], { ...DEFAULT_GRADING, multiple: 'strict' }).ratio).toBe(0);
    expect(grade(m, ['a', 'b'], { ...DEFAULT_GRADING, multiple: 'proportional' }).ratio).toBeCloseTo(2 / 3);
    expect(grade(m, ['a'], { ...DEFAULT_GRADING, multiple: 'fixed', partialRatio: 0.5 }).ratio).toBe(0.5);
    expect(grade(m, ['a', 'c'], { ...DEFAULT_GRADING, multiple: 'proportional' }).ratio).toBe(0);
    expect(grade(q({ type: 'multiple', answer: [] }), ['a'], DEFAULT_GRADING)).toEqual({ correct: null, ratio: 0 });
  });

  it('fill: case/punct, alternatives, orderless bipartite matching', () => {
    const f = q({ type: 'fill', answer: ['Beijing|北京', 'Shanghai'], options: [] });
    expect(grade(f, ['beijing', 'shanghai'], DEFAULT_GRADING).correct).toBe(true);
    expect(grade(f, ['北京。', ' Shanghai '], DEFAULT_GRADING).correct).toBe(true);
    expect(grade(f, ['Shanghai', 'Beijing'], DEFAULT_GRADING).ratio).toBe(0);
    expect(grade(f, ['Shanghai', 'Beijing'], { ...DEFAULT_GRADING, fillOrderless: true }).correct).toBe(true);
    // 同一作答不能匹配两空
    expect(grade(q({ type: 'fill', answer: ['a', 'a|b'], options: [] }), ['a', 'a'], { ...DEFAULT_GRADING, fillOrderless: true }).ratio).toBe(1);
    // 重叠候选答案：二分图最大匹配（贪心会误判为 1/2）
    expect(grade(q({ type: 'fill', answer: ['a|b', 'a'], options: [] }), ['a', 'b'], { ...DEFAULT_GRADING, fillOrderless: true })).toEqual({
      correct: true,
      ratio: 1,
    });
    // 无序填空重复输入同一答案时，逐空标色与二分图得分一致（仅一空为 true，而非全绿）
    const dupQ = q({ type: 'fill', answer: ['北京', '上海'], options: [] });
    expect(gradeFillBlanks(dupQ, ['北京', '北京'], { ...DEFAULT_GRADING, fillOrderless: true })).toEqual([true, false]);
    expect(grade(dupQ, ['北京', '北京'], { ...DEFAULT_GRADING, fillOrderless: true })).toEqual({ correct: false, ratio: 0.5 });
    expect(gradeFillBlanks(q({ type: 'fill', answer: ['a|b', 'a'], options: [] }), ['a', 'b'], { ...DEFAULT_GRADING, fillOrderless: true })).toEqual([true, true]);
    expect(normalizeFill('ＡＢＣ', DEFAULT_GRADING)).toBe('abc');
  });

  it('subjective requires self grade', () => {
    const s = q({ type: 'subjective', answer: ['ref'], options: [] });
    expect(grade(s, ['my answer'], DEFAULT_GRADING).correct).toBeNull();
    expect(grade(s, ['x'], DEFAULT_GRADING, 'partial')).toEqual({ correct: false, ratio: 0.5 });
  });
});

describe('shuffle lock keywords', () => {
  const opts = (...t: string[]) => t.map((text, i) => ({ id: String(i), text }));
  it('detects “以上/全对/A和B” patterns', () => {
    expect(shouldLockOrder(opts('甲', '乙', '丙', '以上都对'))).toBe(true);
    expect(shouldLockOrder(opts('甲', '乙', 'A和B', '都不是'))).toBe(true);
    expect(shouldLockOrder(opts('x', 'y', 'All of the above'))).toBe(true);
    expect(shouldLockOrder(opts('北京', '上海', '广州', '深圳'))).toBe(false);
  });
});

describe('deriveStats (wrong book state machine + SRS)', () => {
  const DAY = 86400_000;
  const at = (t: number, correct: boolean | null, unsure = false, kind: Attempt['kind'] = 'practice') =>
    ({ id: String(t), createdAt: t, correct, unsure, kind }) as Attempt;

  it('enters on wrong, leaves after N consecutive correct', () => {
    expect(deriveStats([at(1, false), at(2, true), at(3, true)], 3).inWrongBook).toBe(true);
    expect(deriveStats([at(1, false), at(2, true), at(3, true), at(4, true)], 3).inWrongBook).toBe(false);
  });

  it('respects manual wrongDismissedAt and re-enters on newer wrong attempt', () => {
    // 在 t=10 答错，在 t=20 手动移出错题本 → 重算后仍不在错题本
    expect(deriveStats([at(10, false)], 3, 20).inWrongBook).toBe(false);
    // 在 t=30 再次答错 → 重新进入错题本
    expect(deriveStats([at(10, false), at(30, false)], 3, 20).inWrongBook).toBe(true);
  });

  it('computes SM-2 spaced repetition intervals and prevents same-day inflation', () => {
    const base = new Date('2026-11-30T09:00:00Z').getTime();
    const s1 = deriveStats([at(base, true)], 3);
    expect(s1.reviewIntervalDays).toBe(1);
    expect(s1.nextReviewAt).toBe(base + DAY);
    // 同一自然日内连刷 3 遍均答对：连对次数正常累计到 3，但复习间隔仍保持 1 天不膨胀
    const sameDay = deriveStats([at(base, true), at(base + 60_000, true), at(base + 120_000, true)], 3);
    expect(sameDay.streak).toBe(3);
    expect(sameDay.reviewIntervalDays).toBe(1);
    // 隔天答对才递增到 3 天
    const s2 = deriveStats([at(base, true), at(base + DAY, true)], 3);
    expect(s2.reviewIntervalDays).toBe(3);
    const s3 = deriveStats([at(base, true), at(base + DAY, true), at(base + 4 * DAY, false)], 3);
    expect(s3.reviewIntervalDays).toBe(1);
  });

  it('unsure correct does not count toward streak', () => {
    const s = deriveStats([at(1, false), at(2, true), at(3, true, true), at(4, true)], 2);
    expect(s.inWrongBook).toBe(true);
    expect(s.streak).toBe(1);
  });

  it('ignores memorize & ungraded, order independent', () => {
    const s = deriveStats([at(3, true), at(1, false), at(2, null), at(4, false, false, 'memorize')], 1);
    expect(s.total).toBe(2);
    expect(s.inWrongBook).toBe(false);
  });

  it('computes study overview (today, streak, due)', () => {
    const nowMs = new Date('2026-11-30T10:00:00Z').getTime();
    const attempts = [at(nowMs - 2 * DAY, true), at(nowMs - DAY, false), at(nowMs - 1000, true), at(nowMs - 500, false)];
    const stats: QuestionStat[] = [
      { ...emptyStat('q1', 'b'), nextReviewAt: nowMs - 1000 },
      { ...emptyStat('q2', 'b'), nextReviewAt: nowMs + DAY },
    ];
    const ov = computeStudyOverview(attempts, stats, nowMs);
    expect(ov.todayCount).toBe(2);
    expect(ov.todayCorrect).toBe(1);
    expect(ov.streakDays).toBe(3);
    expect(ov.dueCount).toBe(1);
  });

  it('computes progress trend (daily curve, 7-day delta, exam scores)', () => {
    const nowMs = new Date('2026-11-30T10:00:00Z').getTime();
    const attempts = [
      at(nowMs - 10 * DAY, true),
      at(nowMs - 10 * DAY + 1000, false),
      at(nowMs - 2 * DAY, true),
      at(nowMs - DAY, true),
      at(nowMs - 1000, true),
    ];
    const exams: Session[] = [
      {
        id: 's1',
        kind: 'exam',
        status: 'finished',
        title: '模拟卷一',
        round: 1,
        startedAt: nowMs - 5 * DAY,
        finishedAt: nowMs - 5 * DAY + 3600_000,
        result: { score: 70, fullScore: 100, correctCount: 7, wrongCount: 3, pendingCount: 0 },
      } as Session,
      {
        id: 's2',
        kind: 'exam',
        status: 'finished',
        title: '模拟卷一',
        round: 2,
        startedAt: nowMs - DAY,
        finishedAt: nowMs - DAY + 3600_000,
        result: { score: 90, fullScore: 100, correctCount: 9, wrongCount: 1, pendingCount: 0 },
      } as Session,
    ];
    const trend = computeProgressTrend(attempts, exams, 14, nowMs);
    expect(trend.daily.length).toBe(4);
    expect(trend.recentAcc).toBe(100);
    expect(trend.prevAcc).toBe(50);
    expect(trend.accDelta).toBe(50);
    expect(trend.exams.map((e) => e.pct)).toEqual([70, 90]);
    expect(trend.bestExamPct).toBe(90);
  });
});

describe('session selection (due, weak & material grouping)', () => {
  it('selects due questions ordered by earliest nextReviewAt', () => {
    const nowMs = 10_000;
    const qs = [q({ id: 'q1' }), q({ id: 'q2' }), q({ id: 'q3' })];
    const stats = new Map<string, QuestionStat>([
      ['q1', { ...emptyStat('q1', 'b'), nextReviewAt: 8_000 }],
      ['q2', { ...emptyStat('q2', 'b'), nextReviewAt: 5_000 }],
      ['q3', { ...emptyStat('q3', 'b'), nextReviewAt: 20_000 }],
    ]);
    const ids = selectQuestions(qs, [], stats, { chapterIds: null, tags: [], types: [], order: 'due', limit: 0 }, () => 0.5, nowMs);
    expect(ids).toEqual(['q2', 'q1']);
  });

  it('keeps material sub-questions together when shuffling randomly', () => {
    const qs = [
      q({ id: 'p1', type: 'material' }),
      q({ id: 'c1', parentId: 'p1', createdAt: 1 }),
      q({ id: 'c2', parentId: 'p1', createdAt: 2 }),
      q({ id: 'solo1', createdAt: 3 }),
      q({ id: 'solo2', createdAt: 4 }),
    ];
    const ids = selectQuestions(qs, [], new Map(), { chapterIds: null, tags: [], types: [], order: 'random', limit: 0 }, () => 0.3);
    const i1 = ids.indexOf('c1');
    const i2 = ids.indexOf('c2');
    expect(i2 - i1).toBe(1);
  });

  it('rounds fractional fullScore cleanly without float artifacts', () => {
    const q1 = q({ id: 'q1', answer: ['b'] });
    const q2 = q({ id: 'q2', answer: ['b'] });
    const q3 = q({ id: 'q3', answer: ['b'] });
    const session = {
      id: 's',
      bankId: 'b',
      kind: 'exam',
      questionIds: ['q1', 'q2', 'q3'],
      answers: { q1: ['b'], q2: ['b'], q3: ['b'] },
      submitted: {},
      selfGrades: {},
      scores: { q1: 0.1, q2: 0.2, q3: 0.3 },
    } as unknown as Session;
    const { result } = computeResult(session, new Map([['q1', q1], ['q2', q2], ['q3', q3]]), DEFAULT_GRADING);
    expect(result.fullScore).toBe(0.6);
    expect(result.score).toBe(0.6);
  });

  it('handles cyclic chapter parentId graphs safely without stack overflow or dropping chapters', () => {
    const cyclic = [
      { id: 'c1', bankId: 'b', parentId: 'c2', name: 'A', order: 0, updatedAt: 1 },
      { id: 'c2', bankId: 'b', parentId: 'c1', name: 'B', order: 1, updatedAt: 1 },
      { id: 'c3', bankId: 'b', parentId: null, name: 'C', order: 2, updatedAt: 1 },
    ];
    const idx = chapterOrderIndex(cyclic);
    expect(idx.size).toBe(3);
    const tree = buildChapterTree(cyclic);
    expect(tree.length).toBeGreaterThanOrEqual(2);
  });

  it('supports per-type quotas (typeLimits) and concentrated grouping (groupByType)', () => {
    const qs = [
      q({ id: 'j1', type: 'judge', createdAt: 1 }),
      q({ id: 'm1', type: 'multiple', createdAt: 2 }),
      q({ id: 's1', type: 'single', createdAt: 3 }),
      q({ id: 'j2', type: 'judge', createdAt: 4 }),
      q({ id: 's2', type: 'single', createdAt: 5 }),
      q({ id: 's3', type: 'single', createdAt: 6 }),
      q({ id: 'm2', type: 'multiple', createdAt: 7 }),
    ];
    // 按题型定量抽题 + 集中分布（单选 → 多选 → 判断）
    const grouped = selectQuestions(qs, [], new Map(), {
      chapterIds: null,
      tags: [],
      types: [],
      order: 'sequential',
      limit: 0,
      typeLimits: { single: 2, multiple: 1, judge: 5 },
      groupByType: true,
    });
    expect(grouped).toEqual(['s1', 's2', 'm1', 'j1', 'j2']);

    // 按题型定量抽题 + 不集中分布（保持原排序穿插）
    const mixed = selectQuestions(qs, [], new Map(), {
      chapterIds: null,
      tags: [],
      types: [],
      order: 'sequential',
      limit: 0,
      typeLimits: { single: 1, judge: 1 },
      groupByType: false,
    });
    expect(mixed).toEqual(['j1', 's1']);

    // 总量模式 + 按题型集中分布
    const totalGrouped = selectQuestions(qs, [], new Map(), {
      chapterIds: null,
      tags: [],
      types: [],
      order: 'sequential',
      limit: 4,
      groupByType: true,
    });
    expect(totalGrouped).toEqual(['s1', 'm1', 'j1', 'j2']);
  });
});

describe('merge', () => {
  it('takes newer updatedAt, adds missing', () => {
    const existing = new Map([
      ['1', { id: '1', updatedAt: 10, v: 'old' }],
      ['2', { id: '2', updatedAt: 50, v: 'local-newer' }],
    ]);
    const r = mergeByUpdatedAt(
      existing,
      [
        { id: '1', updatedAt: 20, v: 'new' },
        { id: '2', updatedAt: 30, v: 'remote-older' },
        { id: '3', updatedAt: 1, v: 'added' },
      ],
      (x) => x.id,
    );
    expect(r.toPut.map((x) => x.v)).toEqual(['new', 'added']);
    expect([r.added, r.updated, r.skipped]).toEqual([1, 1, 1]);
  });

  it('appendMissing dedups', () => {
    expect(appendMissing(new Set(['a']), [{ k: 'a' }, { k: 'b' }, { k: 'b' }], (x) => x.k)).toEqual([{ k: 'b' }]);
  });

  it('mergeQuestionStats protects notes/stars/dismissal from newer ordinary quiz attempts', () => {
    const local = new Map<string, QuestionStat>([
      [
        'q1',
        {
          ...emptyStat('q1', 'b1'),
          starred: true,
          starredUpdatedAt: 100,
          note: '重要口诀',
          noteUpdatedAt: 100,
          wrongDismissedAt: 150,
          updatedAt: 150,
        },
      ],
    ]);
    // 设备 B 在 t=500 刷题（updatedAt 更新，但无笔记、未星标、无字段时间戳）
    const remote: QuestionStat[] = [
      {
        ...emptyStat('q1', 'b1'),
        starred: false,
        note: '',
        wrongDismissedAt: 0,
        updatedAt: 500,
      },
    ];
    const res = mergeQuestionStats(local, remote);
    expect(res.toPut).toHaveLength(1);
    expect(res.toPut[0].starred).toBe(true);
    expect(res.toPut[0].note).toBe('重要口诀');
    expect(res.toPut[0].wrongDismissedAt).toBe(150);

    // 若设备 B 在 t=600 主动编辑了笔记并取消星标，则字段级时间戳胜出
    const remoteEdited: QuestionStat[] = [
      {
        ...emptyStat('q1', 'b1'),
        starred: false,
        starredUpdatedAt: 600,
        note: '更新后的口诀',
        noteUpdatedAt: 600,
        wrongDismissedAt: 700,
        updatedAt: 700,
      },
    ];
    const res2 = mergeQuestionStats(local, remoteEdited);
    expect(res2.toPut[0].starred).toBe(false);
    expect(res2.toPut[0].note).toBe('更新后的口诀');
    expect(res2.toPut[0].wrongDismissedAt).toBe(700);
  });

  it('mergeQuestionStats preserves legacy non-empty notes and stars without field timestamps', () => {
    const local = new Map<string, QuestionStat>([
      ['q1', { ...emptyStat('q1', 'b1'), starred: true, note: '旧版笔记', updatedAt: 100 }],
    ]);
    const remote: QuestionStat[] = [{ ...emptyStat('q1', 'b1'), starred: false, note: '', updatedAt: 500 }];
    const res = mergeQuestionStats(local, remote);
    expect(res.toPut[0].starred).toBe(true);
    expect(res.toPut[0].note).toBe('旧版笔记');
  });

  it('mergeByUpdatedAt respects tombstones and prevents deleted items from resurrecting', () => {
    const localTombs = new Map<string, Tombstone>([['q1', { id: 'q1', entity: 'question', deletedAt: 200 }]]);
    const remoteTombs: Tombstone[] = [{ id: 'q2', entity: 'question', deletedAt: 300 }];
    const { merged } = mergeTombstones(localTombs, remoteTombs);

    const existing = new Map([
      ['q2', { id: 'q2', updatedAt: 100 }],
      ['q3', { id: 'q3', updatedAt: 400 }],
    ]);
    const incoming = [
      { id: 'q1', updatedAt: 150 }, // 已被本地删除（deletedAt 200 >= 150），不得复活
      { id: 'q4', updatedAt: 500 }, // 正常新增
    ];
    const r = mergeByUpdatedAt(existing, incoming, (x) => x.id, merged);
    expect(r.toPut.map((x) => x.id)).toEqual(['q4']);
    expect(r.toDeleteLocal).toEqual(['q2']); // 远程在 300 删除了 q2，本地应同步清理
  });
});
