import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CheckCircle2, ShieldCheck, Wrench } from 'lucide-react';
import { db } from '../db/schema';
import { DEFAULT_GRADING, type Bank, type GradingRules, type MultipleRule, type Question } from '../db/types';
import { applyBankRepair, updateBank } from '../db/repo';
import { analyzeBankRepair } from '../core/repair';
import { triggerFeedback } from '../core/feedback';
import { Badge, Button, Field, Input, Modal, Select, Textarea, Toggle, confirmDialog, cx, toast } from './ui';

export function GradingRulesForm({ value, onChange }: { value: GradingRules; onChange: (g: GradingRules) => void }) {
  const set = (p: Partial<GradingRules>) => onChange({ ...value, ...p });
  return (
    <div className="space-y-4">
      <div className="grid gap-3.5 sm:grid-cols-2">
        <Field label="多选少选（无错选）">
          <Select value={value.multiple} onChange={(e) => set({ multiple: e.target.value as MultipleRule })}>
            <option value="strict">不得分（严格全对）</option>
            <option value="proportional">按选对比例得分</option>
            <option value="fixed">得固定比例分</option>
          </Select>
        </Field>
        {value.multiple === 'fixed' && (
          <Field label="少选比例（如 0.5）">
            <Input
              type="number"
              step={0.1}
              min={0}
              max={1}
              value={value.partialRatio}
              onChange={(e) => {
                const n = Number(e.target.value);
                set({ partialRatio: Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0 });
              }}
            />
          </Field>
        )}
        <Field label="错题连对移出次数">
          <Input type="number" min={1} max={20} value={value.wrongRemoveStreak} onChange={(e) => set({ wrongRemoveStreak: Math.max(1, Number(e.target.value) || 1) })} />
        </Field>
      </div>
      <div className="divide-y divide-line/60 border-y border-line/70">
        <Toggle checked={value.fillIgnoreCase} onChange={(v) => set({ fillIgnoreCase: v })} label="填空忽略大小写" />
        <Toggle checked={value.fillIgnorePunct} onChange={(v) => set({ fillIgnorePunct: v })} label="填空忽略空格与标点" />
        <Toggle checked={value.fillOrderless} onChange={(v) => set({ fillOrderless: v })} label="多空答案可互换顺序" />
      </div>
    </div>
  );
}

export type BankSettingsTab = 'basic' | 'grading' | 'repair';

export function BankSettings({
  open,
  onClose,
  bank,
  initialTab = 'basic',
}: {
  open: boolean;
  onClose: () => void;
  bank: Bank;
  initialTab?: BankSettingsTab;
}) {
  const [tab, setTab] = useState<BankSettingsTab>(initialTab);
  const [name, setName] = useState(bank.name);
  const [desc, setDesc] = useState(bank.description);
  const [grading, setGrading] = useState<GradingRules>({ ...DEFAULT_GRADING, ...bank.grading });
  const [fixLeakedStem, setFixLeakedStem] = useState(true);
  const [fixOptionPrefix, setFixOptionPrefix] = useState(true);
  const [removeFakeQuestions, setRemoveFakeQuestions] = useState(true);
  const [repairing, setRepairing] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setName(bank.name);
      setDesc(bank.description);
      setGrading({ ...DEFAULT_GRADING, ...bank.grading });
      setFixLeakedStem(true);
      setFixOptionPrefix(true);
      setRemoveFakeQuestions(true);
    }
  }, [open, bank, initialTab]);

  const bankQuestions = useLiveQuery(
    () => (open && tab === 'repair' ? db.questions.where('bankId').equals(bank.id).toArray() : Promise.resolve([] as Question[])),
    [open, tab, bank.id],
  );
  const repairPlan = useMemo(() => analyzeBankRepair(bankQuestions ?? []), [bankQuestions]);
  const totalIssues = repairPlan.stemFixes.length + repairPlan.optionFixes.length + repairPlan.removals.length;
  const selectedFixCount =
    (fixLeakedStem ? repairPlan.stemFixes.length : 0) +
    (fixOptionPrefix ? repairPlan.optionFixes.length : 0) +
    (removeFakeQuestions ? repairPlan.removals.length : 0);

  const save = async () => {
    if (!name.trim()) {
      triggerFeedback('bad');
      return toast('请输入题库名称', 'bad');
    }
    await updateBank(bank.id, { name: name.trim(), description: desc, grading });
    triggerFeedback('ok');
    toast('已保存', 'ok');
    onClose();
  };

  const runRepair = async () => {
    if (selectedFixCount === 0 || repairing) return;
    const msgParts: string[] = [];
    if (fixLeakedStem && repairPlan.stemFixes.length) msgParts.push(`清洗 ${repairPlan.stemFixes.length} 道题干残留答案/空括号`);
    if (fixOptionPrefix && repairPlan.optionFixes.length) msgParts.push(`去除 ${repairPlan.optionFixes.length} 道题的重复选项前缀`);
    if (removeFakeQuestions && repairPlan.removals.length) msgParts.push(`移除 ${repairPlan.removals.length} 条误切的大题标题或空白废题`);
    const ok = await confirmDialog('执行无损清洗修复？', `${msgParts.join('；')}。所有正常题目的刷题进度、错题本、收藏与笔记都会完整保留。`, {
      okText: '立即修复',
    });
    if (!ok) return;
    setRepairing(true);
    try {
      const res = await applyBankRepair(bank.id, { fixLeakedStem, fixOptionPrefix, removeFakeQuestions });
      triggerFeedback('ok');
      toast(`修复完成：原地更新 ${res.updated} 题${res.deleted ? `，清理 ${res.deleted} 条假题` : ''}（进度已保留）`, 'ok');
    } catch (e) {
      triggerFeedback('bad');
      toast('修复失败：' + (e as Error).message, 'bad');
    } finally {
      setRepairing(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tab === 'repair' ? '题库清洗与无损修复' : '题库设置'}
      width={560}
      footer={
        tab === 'repair' ? (
          <>
            <Button onClick={onClose}>关闭</Button>
            <Button
              variant="primary"
              icon={<Wrench size={14} />}
              disabled={selectedFixCount === 0 || repairing}
              onClick={runRepair}
            >
              {repairing ? '修复中…' : `一键修复（${selectedFixCount}）`}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>取消</Button>
            <Button variant="primary" onClick={save}>
              保存
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-surface2 p-1">
          {(
            [
              ['basic', '基本信息'],
              ['grading', '判分规则'],
              ['repair', '清洗修复'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={cx('rounded-md py-1.5 text-sm font-medium transition-colors', tab === k ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg')}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'basic' ? (
          <div className="space-y-4">
            <Field label="题库名称">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="描述">
              <Textarea rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="可选备注…" />
            </Field>
          </div>
        ) : tab === 'grading' ? (
          <GradingRulesForm value={grading} onChange={setGrading} />
        ) : (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-ok/25 bg-ok-soft/60 px-3.5 py-2.5 text-xs leading-relaxed text-fg">
              <ShieldCheck size={16} className="mt-0.5 shrink-0 text-ok" />
              <span>原地清洗只修正题目文本，不改题目与选项 ID，刷题记录、错题本、收藏夹、笔记和进行中会话都会完整保留。</span>
            </div>

            {bankQuestions === undefined ? (
              <div className="py-8 text-center text-sm text-muted">正在扫描题库…</div>
            ) : totalIssues === 0 ? (
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                <CheckCircle2 size={32} className="text-ok" />
                <div className="text-sm font-semibold text-fg">题库很干净，未发现常见污染</div>
                <div className="text-xs text-muted">已扫描 {bankQuestions.length} 条记录，无泄题括号、重复选项前缀或大题标题假题。</div>
              </div>
            ) : (
              <div className="space-y-3">
                {repairPlan.stemFixes.length > 0 && (
                  <div className="rounded-xl border border-line bg-bg/50 p-3">
                    <label className="flex cursor-pointer items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-medium text-fg">
                        <input
                          type="checkbox"
                          checked={fixLeakedStem}
                          onChange={(e) => setFixLeakedStem(e.target.checked)}
                          className="accent-[var(--primary)]"
                        />
                        清洗题干泄题答案与超长空括号
                      </span>
                      <Badge tone="warn">{repairPlan.stemFixes.length} 题</Badge>
                    </label>
                    <div className="mt-2.5 space-y-1.5 border-t border-line/60 pt-2 text-xs">
                      {repairPlan.stemFixes.slice(0, 4).map((item) => (
                        <div key={item.id} className="space-y-0.5 rounded-lg bg-surface px-2.5 py-1.5">
                          <div className="truncate text-bad line-through opacity-80">{item.before.replace(/\s+/g, ' ')}</div>
                          <div className="truncate text-ok">{item.after.replace(/\s+/g, ' ')}</div>
                        </div>
                      ))}
                      {repairPlan.stemFixes.length > 4 && (
                        <div className="text-[11px] text-muted">还有 {repairPlan.stemFixes.length - 4} 题未展开…</div>
                      )}
                    </div>
                  </div>
                )}

                {repairPlan.optionFixes.length > 0 && (
                  <div className="rounded-xl border border-line bg-bg/50 p-3">
                    <label className="flex cursor-pointer items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-medium text-fg">
                        <input
                          type="checkbox"
                          checked={fixOptionPrefix}
                          onChange={(e) => setFixOptionPrefix(e.target.checked)}
                          className="accent-[var(--primary)]"
                        />
                        去除选项内重复字母前缀（如 A. / B、）
                      </span>
                      <Badge tone="warn">{repairPlan.optionFixes.length} 题</Badge>
                    </label>
                    <div className="mt-2.5 space-y-1.5 border-t border-line/60 pt-2 text-xs">
                      {repairPlan.optionFixes.slice(0, 3).map((item) => (
                        <div key={item.id} className="rounded-lg bg-surface px-2.5 py-1.5">
                          <div className="truncate text-muted">{item.stem.replace(/\s+/g, ' ')}</div>
                          <div className="mt-0.5 truncate text-ok">{item.afterOptions.slice(0, 2).join(' ｜ ')}</div>
                        </div>
                      ))}
                      {repairPlan.optionFixes.length > 3 && (
                        <div className="text-[11px] text-muted">还有 {repairPlan.optionFixes.length - 3} 题未展开…</div>
                      )}
                    </div>
                  </div>
                )}

                {repairPlan.removals.length > 0 && (
                  <div className="rounded-xl border border-line bg-bg/50 p-3">
                    <label className="flex cursor-pointer items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-medium text-fg">
                        <input
                          type="checkbox"
                          checked={removeFakeQuestions}
                          onChange={(e) => setRemoveFakeQuestions(e.target.checked)}
                          className="accent-[var(--primary)]"
                        />
                        移除误切的大题标题 / 空白废题
                      </span>
                      <Badge tone="bad">{repairPlan.removals.length} 条</Badge>
                    </label>
                    <div className="mt-2.5 space-y-1 border-t border-line/60 pt-2 text-xs">
                      {repairPlan.removals.slice(0, 5).map((item) => (
                        <div key={item.id} className="truncate rounded-lg bg-surface px-2.5 py-1.5 text-bad">
                          {item.stem}
                        </div>
                      ))}
                      {repairPlan.removals.length > 5 && (
                        <div className="text-[11px] text-muted">还有 {repairPlan.removals.length - 5} 条未展开…</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
