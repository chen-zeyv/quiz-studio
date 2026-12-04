import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { DEFAULT_GRADING, QUESTION_TYPE_LABEL, type GradingRules, type Paper, type Question, type QuestionType } from '../db/types';
import { savePaper } from '../db/repo';
import { triggerFeedback } from '../core/feedback';
import { now, uid } from '../core/id';
import { GradingRulesForm } from './BankSettings';
import { Button, Field, Input, Modal, Toggle, cx, toast } from './ui';

const TYPE_ORDER: QuestionType[] = ['single', 'multiple', 'judge', 'fill', 'subjective'];

/** 新建 / 编辑真题套卷：支持统一分值与按题型分别赋分 */
export function PaperModal({
  open,
  onClose,
  bankId,
  paper,
  questionIds,
}: {
  open: boolean;
  onClose: () => void;
  bankId: string;
  /** 编辑已有套卷 */
  paper?: Paper | null;
  /** 新建时包含的题目 */
  questionIds?: string[];
}) {
  const [name, setName] = useState('');
  const [duration, setDuration] = useState(120);
  const [scoreMode, setScoreMode] = useState<'uniform' | 'byType'>('uniform');
  const [score, setScore] = useState(1);
  const [typeScores, setTypeScores] = useState<Partial<Record<QuestionType, number>>>({});
  const [override, setOverride] = useState(false);
  const [grading, setGrading] = useState<GradingRules>(DEFAULT_GRADING);

  const targetIds = useMemo(() => (paper ? paper.items.map((i) => i.questionId) : (questionIds ?? [])), [paper, questionIds]);
  const questions = useLiveQuery(
    async () => {
      if (!open || !targetIds.length) return [] as Question[];
      return (await db.questions.bulkGet(targetIds)).filter((q): q is Question => !!q);
    },
    [open, targetIds.join(',')],
  );

  const qmap = useMemo(() => new Map((questions ?? []).map((q) => [q.id, q])), [questions]);
  const typeCounts = useMemo(() => {
    const m = new Map<QuestionType, number>();
    for (const id of targetIds) {
      const t = qmap.get(id)?.type;
      if (t && t !== 'material') m.set(t, (m.get(t) ?? 0) + 1);
    }
    return TYPE_ORDER.filter((t) => (m.get(t) ?? 0) > 0).map((t) => ({ type: t, count: m.get(t)! }));
  }, [targetIds, qmap]);

  const scoresInitRef = useRef(false);
  const savingRef = useRef(false);
  useEffect(() => {
    if (!open) {
      scoresInitRef.current = false;
      return;
    }
    scoresInitRef.current = false;
    setName(paper?.name ?? '');
    setDuration(paper?.durationMin ?? 120);
    setScore(paper?.items[0]?.score ?? 1);
    setOverride(!!paper?.grading);
    setGrading(paper?.grading ?? DEFAULT_GRADING);
  }, [open, paper]);

  useEffect(() => {
    if (!open || !questions?.length || scoresInitRef.current) return;
    scoresInitRef.current = true;
    const init: Partial<Record<QuestionType, number>> = {};
    const scoreById = new Map(paper?.items.map((i) => [i.questionId, i.score]) ?? []);
    const distinctScores = new Set<number>();
    for (const q of questions) {
      if (q.type === 'material') continue;
      const s = scoreById.get(q.id) ?? (q.type === 'multiple' ? 2 : q.type === 'subjective' ? 10 : 1);
      if (init[q.type] === undefined) init[q.type] = s;
      if (paper) distinctScores.add(s);
    }
    setTypeScores(init);
    setScoreMode(paper && distinctScores.size > 1 ? 'byType' : 'uniform');
  }, [open, paper, questions]);

  const totalScore = useMemo(() => {
    if (scoreMode === 'uniform') return +(targetIds.length * score).toFixed(2);
    let sum = 0;
    for (const id of targetIds) {
      const t = qmap.get(id)?.type;
      sum += t ? (typeScores[t] ?? score) : score;
    }
    return +sum.toFixed(2);
  }, [scoreMode, targetIds, score, qmap, typeScores]);

  const save = async () => {
    if (savingRef.current) return;
    if (!name.trim()) {
      triggerFeedback('bad');
      return toast('请输入套卷名称', 'bad');
    }
    const t = now();
    const items = targetIds.map((id) => {
      const qType = qmap.get(id)?.type;
      const itemScore = scoreMode === 'byType' && qType ? (typeScores[qType] ?? score) : score;
      return { questionId: id, score: itemScore };
    });
    if (!items.length) return toast('套卷中没有题目', 'bad');
    savingRef.current = true;
    try {
      await savePaper({
        id: paper?.id ?? uid(),
        bankId,
        name: name.trim(),
        items,
        durationMin: duration,
        grading: override ? grading : null,
        createdAt: paper?.createdAt ?? t,
        updatedAt: t,
      });
      triggerFeedback('ok');
      toast(paper ? '套卷已更新' : `已创建套卷（${items.length} 题 · 满分 ${totalScore}）`, 'ok');
      onClose();
    } finally {
      savingRef.current = false;
    }
  };

  const count = targetIds.length;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={paper ? '编辑套卷' : '组成真题套卷'}
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted tabular-nums">
            共 {count} 题 · 满分 <b className="text-fg">{totalScore}</b>
          </span>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={save}>
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="套卷名称">
          <Input value={name} autoFocus placeholder="例如：2024 年国考行测真题" onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="时长（分钟，0 = 不计时）">
            <Input type="number" min={0} value={duration} onChange={(e) => setDuration(Math.max(0, Number(e.target.value) || 0))} />
          </Field>
          <Field label="赋分方式">
            <div className="flex h-10.5 gap-1 rounded-theme bg-surface2 p-1 text-xs sm:h-9">
              {(
                [
                  ['uniform', '统一分值'],
                  ['byType', '按题型赋分'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    triggerFeedback('tap');
                    setScoreMode(k);
                  }}
                  className={cx(
                    'flex-1 rounded-md font-medium transition-colors',
                    scoreMode === k ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </Field>
        </div>

        {scoreMode === 'uniform' ? (
          <Field label="每题分值">
            <Input type="number" min={0} step={0.5} value={score} onChange={(e) => setScore(Math.max(0, Number(e.target.value) || 0))} />
          </Field>
        ) : (
          <div className="grid gap-3 rounded-xl border border-line/70 bg-bg/50 p-3.5 sm:grid-cols-2">
            {typeCounts.map(({ type, count: c }) => (
              <Field key={type} label={`${QUESTION_TYPE_LABEL[type]}（${c} 题）`}>
                <Input
                  type="number"
                  min={0}
                  step={0.5}
                  value={typeScores[type] ?? 1}
                  onChange={(e) => setTypeScores((prev) => ({ ...prev, [type]: Math.max(0, Number(e.target.value) || 0) }))}
                />
              </Field>
            ))}
          </div>
        )}

        <Toggle checked={override} onChange={setOverride} label="本套卷使用独立判分规则" />
        {override && <GradingRulesForm value={grading} onChange={setGrading} />}
      </div>
    </Modal>
  );
}
