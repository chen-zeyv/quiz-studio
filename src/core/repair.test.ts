import { describe, expect, it } from 'vitest';
import type { Question } from '../db/types';
import { analyzeBankRepair, buildRepairMutation } from './repair';

function makeQ(patch: Partial<Question>): Question {
  return {
    id: 'q1',
    bankId: 'b1',
    chapterId: null,
    parentId: null,
    type: 'single',
    stem: '',
    options: [
      { id: 'optA', text: '甲' },
      { id: 'optB', text: '乙' },
      { id: 'optC', text: '丙' },
      { id: 'optD', text: '丁' },
    ],
    answer: ['optA'],
    analysis: '',
    tags: [],
    difficulty: 3,
    allowShuffle: true,
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

describe('bank lossless repair', () => {
  it('cleans leaked choice/judge answers in stem while preserving question & option IDs', () => {
    const q1 = makeQ({
      id: 'q1',
      stem: '这一思想背后的哲学依据是（A）',
      answer: ['optA'],
    });
    const q2 = makeQ({
      id: 'q2',
      type: 'multiple',
      stem: '下列说法正确的有（AC）。\n① 第一条\n② 第二条',
      answer: ['optA', 'optC'],
    });
    const q3 = makeQ({
      id: 'q3',
      type: 'judge',
      stem: '社会发展是直线上升的。错',
      options: [],
      answer: ['false'],
    });
    const q4 = makeQ({
      id: 'q4',
      stem: '如图(A)所示，该电路电流方向为（　）',
      answer: ['optA'],
    });

    const plan = analyzeBankRepair([q1, q2, q3, q4]);
    expect(plan.stemFixes.map((x) => x.id)).toEqual(['q1', 'q2', 'q3']);
    expect(plan.stemFixes[0].after).toBe('这一思想背后的哲学依据是（　）');
    expect(plan.stemFixes[1].after).toBe('下列说法正确的有（　）。\n① 第一条\n② 第二条');
    expect(plan.stemFixes[2].after).toBe('社会发展是直线上升的。');

    const { toUpdate, toDeleteIds } = buildRepairMutation([q1, q2, q3, q4], {
      fixLeakedStem: true,
      fixOptionPrefix: true,
      removeFakeQuestions: true,
    });
    expect(toDeleteIds).toEqual([]);
    expect(toUpdate.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);
    expect(toUpdate[0].options.map((o) => o.id)).toEqual(['optA', 'optB', 'optC', 'optD']);
    expect(toUpdate[0].answer).toEqual(['optA']);
  });

  it('strips duplicated option letter prefixes without changing option IDs', () => {
    const q = makeQ({
      id: 'q-opt',
      stem: '正常题干',
      options: [
        { id: 'o1', text: 'A. 第一项' },
        { id: 'o2', text: 'B、第二项' },
        { id: 'o3', text: '(C) 第三项' },
      ],
      answer: ['o2'],
    });

    const { toUpdate } = buildRepairMutation([q], {
      fixLeakedStem: true,
      fixOptionPrefix: true,
      removeFakeQuestions: true,
    });
    expect(toUpdate).toHaveLength(1);
    expect(toUpdate[0].options).toEqual([
      { id: 'o1', text: '第一项' },
      { id: 'o2', text: '第二项' },
      { id: 'o3', text: '第三项' },
    ]);
    expect(toUpdate[0].answer).toEqual(['o2']);
  });

  it('flags fake section header subjective questions for deletion without touching real subjective questions', () => {
    const fake1 = makeQ({
      id: 'fake1',
      type: 'subjective',
      stem: '判断对错题（每题1分，共10题10分）',
      options: [],
      answer: [],
    });
    const fake2 = makeQ({
      id: 'fake2',
      type: 'subjective',
      stem: '三、多项选择题（共5题）',
      options: [],
      answer: [],
    });
    const realSubj = makeQ({
      id: 'real1',
      type: 'subjective',
      stem: '简述实践与认识的辩证关系。',
      options: [],
      answer: [],
    });

    const plan = analyzeBankRepair([fake1, fake2, realSubj]);
    expect(plan.removals.map((r) => r.id)).toEqual(['fake1', 'fake2']);
  });
});
