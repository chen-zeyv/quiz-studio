import { useEffect, useState } from 'react';
import { DEFAULT_GRADING, type Bank, type GradingRules, type MultipleRule } from '../db/types';
import { updateBank } from '../db/repo';
import { Button, Field, Input, Modal, Select, Textarea, Toggle, toast } from './ui';

export function GradingRulesForm({ value, onChange }: { value: GradingRules; onChange: (g: GradingRules) => void }) {
  const set = (p: Partial<GradingRules>) => onChange({ ...value, ...p });
  return (
    <div className="space-y-3">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="多选题少选（无错选）时">
          <Select value={value.multiple} onChange={(e) => set({ multiple: e.target.value as MultipleRule })}>
            <option value="strict">不得分（严格全对）</option>
            <option value="proportional">按选对比例得分</option>
            <option value="fixed">得固定比例分</option>
          </Select>
        </Field>
        {value.multiple === 'fixed' && (
          <Field label="少选得分比例" hint="例如 0.5 = 得一半分">
            <Input type="number" step={0.1} min={0} max={1} value={value.partialRatio} onChange={(e) => set({ partialRatio: Number(e.target.value) })} />
          </Field>
        )}
        <Field label="错题连续答对几次后移出错题本">
          <Input type="number" min={1} max={20} value={value.wrongRemoveStreak} onChange={(e) => set({ wrongRemoveStreak: Math.max(1, Number(e.target.value) || 1) })} />
        </Field>
      </div>
      <Toggle checked={value.fillIgnoreCase} onChange={(v) => set({ fillIgnoreCase: v })} label="填空题忽略大小写" />
      <Toggle checked={value.fillIgnorePunct} onChange={(v) => set({ fillIgnorePunct: v })} label="填空题忽略空格与标点" />
      <Toggle checked={value.fillOrderless} onChange={(v) => set({ fillOrderless: v })} label="多空填空题答案可互换顺序" />
    </div>
  );
}

export function BankSettings({ open, onClose, bank }: { open: boolean; onClose: () => void; bank: Bank }) {
  const [name, setName] = useState(bank.name);
  const [desc, setDesc] = useState(bank.description);
  const [grading, setGrading] = useState<GradingRules>({ ...DEFAULT_GRADING, ...bank.grading });
  useEffect(() => {
    if (open) {
      setName(bank.name);
      setDesc(bank.description);
      setGrading({ ...DEFAULT_GRADING, ...bank.grading });
    }
  }, [open, bank]);

  const save = async () => {
    if (!name.trim()) return toast('请输入题库名称', 'bad');
    await updateBank(bank.id, { name: name.trim(), description: desc, grading });
    toast('已保存', 'ok');
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="题库设置"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={save}>
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="题库名称">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="描述">
          <Textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />
        </Field>
        <div className="border-t border-line pt-4">
          <div className="mb-3 text-sm font-semibold">判分规则</div>
          <GradingRulesForm value={grading} onChange={setGrading} />
        </div>
      </div>
    </Modal>
  );
}
