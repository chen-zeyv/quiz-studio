import { useEffect, useState } from 'react';
import { DEFAULT_GRADING, type GradingRules, type Paper } from '../db/types';
import { savePaper } from '../db/repo';
import { now, uid } from '../core/id';
import { GradingRulesForm } from './BankSettings';
import { Button, Field, Input, Modal, Toggle, toast } from './ui';

/** 新建 / 编辑真题套卷 */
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
  const [score, setScore] = useState(1);
  const [override, setOverride] = useState(false);
  const [grading, setGrading] = useState<GradingRules>(DEFAULT_GRADING);

  useEffect(() => {
    if (!open) return;
    setName(paper?.name ?? '');
    setDuration(paper?.durationMin ?? 120);
    setScore(paper?.items[0]?.score ?? 1);
    setOverride(!!paper?.grading);
    setGrading(paper?.grading ?? DEFAULT_GRADING);
  }, [open, paper]);

  const save = async () => {
    if (!name.trim()) return toast('请输入套卷名称', 'bad');
    const t = now();
    const items = paper ? paper.items.map((i) => ({ ...i, score })) : (questionIds ?? []).map((id) => ({ questionId: id, score }));
    if (!items.length) return toast('套卷中没有题目', 'bad');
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
    toast(paper ? '套卷已更新' : `已创建套卷（${items.length} 题）`, 'ok');
    onClose();
  };

  const count = paper?.items.length ?? questionIds?.length ?? 0;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={paper ? '编辑套卷' : '组成真题套卷'}
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted">
            共 {count} 题 · 满分 {+(count * score).toFixed(2)}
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
          <Field label="考试时长（分钟）" hint="0 表示不计时">
            <Input type="number" min={0} value={duration} onChange={(e) => setDuration(Math.max(0, Number(e.target.value) || 0))} />
          </Field>
          <Field label="每题分值">
            <Input type="number" min={0} step={0.5} value={score} onChange={(e) => setScore(Math.max(0, Number(e.target.value) || 0))} />
          </Field>
        </div>
        <Toggle checked={override} onChange={setOverride} label="本套卷使用独立判分规则" hint="不开启时沿用题库的判分规则" />
        {override && <GradingRulesForm value={grading} onChange={setGrading} />}
      </div>
    </Modal>
  );
}
