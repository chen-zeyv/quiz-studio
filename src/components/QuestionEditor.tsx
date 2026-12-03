import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, Lock, Plus, Trash2, Unlock } from 'lucide-react';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type Question, type QuestionType } from '../db/types';
import { autoAllowShuffle, blankQuestion, clearStagedMedia, saveQuestion } from '../db/repo';
import { uid } from '../core/id';
import { appendAnalysisTemplate, hasAnalysisTemplate } from '../core/analysis';
import { letterOf, shouldLockOrder } from '../core/shuffle';
import { countBlanks } from '../core/textParser';
import { triggerFeedback } from '../core/feedback';
import { getPlatform } from '../core/platform';
import { MarkdownField } from './MarkdownField';
import { flattenChapters } from './chapterUtils';
import { Button, Field, IconButton, Input, Modal, Select, Textarea, Toggle, confirmDialog, cx, toast } from './ui';

const TYPES: QuestionType[] = ['single', 'multiple', 'judge', 'fill', 'subjective', 'material'];

function validate(q: Question): string | null {
  if (!q.stem.trim()) return '请填写题干';
  if (q.type === 'single' || q.type === 'multiple') {
    if (q.options.filter((o) => o.text.trim()).length < 2) return '至少需要 2 个非空选项';
    if (q.answer.length === 0) return '请勾选正确答案';
    if (q.type === 'single' && q.answer.length > 1) return '单选题只能有一个正确答案';
  }
  if (q.type === 'judge' && q.answer.length !== 1) return '请选择判断题答案';
  if (q.type === 'fill' && (q.answer.length === 0 || q.answer.some((a) => !a.trim()))) return '请填写每个空的答案';
  return null;
}

export function QuestionEditor({
  open,
  onClose,
  bankId,
  questionId,
  defaultChapterId,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  bankId: string;
  /** 为空表示新建 */
  questionId?: string | null;
  defaultChapterId?: string | null;
  onSaved?: (q: Question) => void;
}) {
  const [q, setQ] = useState<Question | null>(null);
  const [tagText, setTagText] = useState('');
  const [shuffleTouched, setShuffleTouched] = useState(false);
  const initialSnapRef = useRef<string>('');
  const savingRef = useRef(false);
  const saveRef = useRef<(andNew: boolean) => void>(() => {});
  const chapters = useLiveQuery(() => db.chapters.where('bankId').equals(bankId).toArray(), [bankId]) ?? [];
  const materials =
    useLiveQuery(() => db.questions.where('bankId').equals(bankId).filter((x) => x.type === 'material').toArray(), [bankId]) ?? [];
  const chapterOptions = useMemo(() => flattenChapters(chapters), [chapters]);

  const snapOf = (item: Question, tagsStr: string) =>
    JSON.stringify({
      type: item.type,
      stem: item.stem,
      options: item.options,
      answer: item.answer,
      analysis: item.analysis,
      chapterId: item.chapterId,
      parentId: item.parentId,
      difficulty: item.difficulty,
      allowShuffle: item.allowShuffle,
      tags: tagsStr,
    });

  useEffect(() => {
    if (!open) {
      setQ(null);
      savingRef.current = false;
      return;
    }
    let alive = true;
    setShuffleTouched(false);
    (async () => {
      const existing = questionId ? await db.questions.get(questionId) : undefined;
      if (!alive) return;
      const base = existing ? structuredClone(existing) : blankQuestion(bankId, defaultChapterId ?? null);
      const initTags = base.tags.join(', ');
      initialSnapRef.current = snapOf(base, initTags);
      setQ(base);
      setTagText(initTags);
      if (existing) setShuffleTouched(true);
    })();
    return () => {
      alive = false;
    };
  }, [open, questionId, bankId, defaultChapterId]);

  // 桌面端快捷键：Ctrl+S / ⌘S 保存题目（使用 ref 避免每次按键重绑监听器）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveRef.current(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open || !q) return null;

  const update = (patch: Partial<Question>) =>
    setQ((cur) => {
      if (!cur) return cur;
      const next = { ...cur, ...patch };
      if (!shuffleTouched && patch.options) next.allowShuffle = autoAllowShuffle(next);
      return next;
    });

  /** 在解析末尾追加结构化模板；不覆盖已有内容，已有模板则提示 */
  const insertAnalysisTemplate = () => {
    if (hasAnalysisTemplate(q.analysis)) return toast('已有结构模板');
    update({ analysis: appendAnalysisTemplate(q.analysis) });
  };

  const changeType = (type: QuestionType) => {
    let answer: string[] = [];
    let options = q.options;
    if (type === 'single' || type === 'multiple') {
      if (options.length < 2) options = [0, 1, 2, 3].map(() => ({ id: uid(), text: '' }));
      answer = q.type === 'single' || q.type === 'multiple' ? q.answer : [];
      if (type === 'single') answer = answer.slice(0, 1);
    } else if (type === 'fill') {
      answer = Array.from({ length: Math.max(1, countBlanks(q.stem)) }, () => '');
    } else if (type === 'judge') {
      answer = [];
    } else if (type === 'subjective') {
      answer = [''];
    }
    update({ type, answer, options, parentId: type === 'material' ? null : q.parentId });
  };

  const toggleAnswer = (optId: string) => {
    triggerFeedback('tap');
    if (q.type === 'single') update({ answer: [optId] });
    else update({ answer: q.answer.includes(optId) ? q.answer.filter((a) => a !== optId) : [...q.answer, optId] });
  };

  const moveOption = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= q.options.length) return;
    const options = q.options.slice();
    [options[i], options[j]] = [options[j], options[i]];
    update({ options });
  };

  const save = async (andNew: boolean) => {
    if (savingRef.current) return;
    const cleaned: Question = {
      ...q,
      options: q.type === 'single' || q.type === 'multiple' ? q.options.filter((o) => o.text.trim()) : [],
      tags: tagText
        .split(/[,，、\s]+/)
        .map((t) => t.trim())
        .filter(Boolean),
    };
    if (cleaned.type === 'single' || cleaned.type === 'multiple') {
      cleaned.answer = cleaned.answer.filter((a) => cleaned.options.some((o) => o.id === a));
    }
    const err = validate(cleaned);
    if (err) return toast(err, 'bad');
    savingRef.current = true;
    try {
      const saved = await saveQuestion(cleaned);
      toast(questionId ? `已保存（版本 v${saved.version}）` : '已添加题目', 'ok');
      onSaved?.(saved);
      if (andNew) {
        const next = blankQuestion(bankId, cleaned.chapterId);
        next.type = cleaned.type === 'material' ? 'single' : cleaned.type;
        next.parentId = cleaned.type === 'material' ? saved.id : cleaned.parentId;
        next.tags = cleaned.tags;
        next.difficulty = cleaned.difficulty;
        if (next.type === 'fill') next.answer = [''];
        if (next.type === 'subjective') next.answer = [''];
        if (next.type === 'judge') next.answer = [];
        const nextTags = next.tags.join(', ');
        initialSnapRef.current = snapOf(next, nextTags);
        setQ(next);
        setTagText(nextTags);
        setShuffleTouched(false);
      } else onClose();
    } finally {
      savingRef.current = false;
    }
  };
  saveRef.current = save;

  const isDirty = initialSnapRef.current !== '' && snapOf(q, tagText) !== initialSnapRef.current;
  const requestClose = async () => {
    if (!isDirty) {
      clearStagedMedia();
      return onClose();
    }
    const ok = await confirmDialog('放弃未保存的修改？', '当前题目内容有未保存的改动，关闭后将会丢失。', {
      danger: true,
      okText: '放弃修改',
    });
    if (ok) {
      clearStagedMedia();
      onClose();
    }
  };

  const locked = shouldLockOrder(q.options);

  return (
    <Modal
      open={open}
      onClose={requestClose}
      width={820}
      title={questionId ? `编辑题目 · v${q.version}` : '新建题目'}
      footer={
        <>
          <Button onClick={requestClose}>取消</Button>
          {!questionId && <Button onClick={() => save(true)}>保存并继续</Button>}
          <Button variant="primary" title={`保存 (${getPlatform().modKey === '⌘' ? '⌘S' : 'Ctrl+S'})`} onClick={() => save(false)}>
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {TYPES.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => changeType(t)}
              className={cx(
                'rounded-full border px-3 py-1 text-sm transition',
                q.type === t ? 'border-primary bg-primary text-primary-fg' : 'border-line hover:bg-surface2',
              )}
            >
              {QUESTION_TYPE_LABEL[t]}
              {t === 'material' && '（共用题干）'}
            </button>
          ))}
        </div>

        {q.type !== 'material' && materials.length > 0 && (
          <Field label="所属材料（材料组合题的小题）">
            <Select value={q.parentId ?? ''} onChange={(e) => update({ parentId: e.target.value || null })}>
              <option value="">— 独立题目 —</option>
              {materials
                .filter((m) => m.id !== q.id)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.stem.replace(/\s+/g, ' ').slice(0, 50)}
                  </option>
                ))}
            </Select>
          </Field>
        )}

        <Field label={q.type === 'material' ? '材料内容' : '题干'} hint={q.type === 'fill' ? '用 ____（两个以上下划线）表示填空位置' : undefined}>
          <MarkdownField value={q.stem} onChange={(stem) => update({ stem })} rows={q.type === 'material' ? 8 : 4} autoFocus />
        </Field>

        {(q.type === 'single' || q.type === 'multiple') && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">选项 · 点击字母标记正确答案{q.type === 'multiple' && '（可多选）'}</span>
              <span className="flex items-center gap-1 text-xs text-muted">
                {q.allowShuffle ? <Unlock size={12} /> : <Lock size={12} />}
                {locked && !shuffleTouched ? '检测到“以上/全对”等表述，已自动锁定顺序' : q.allowShuffle ? '允许乱序' : '锁定顺序'}
              </span>
            </div>
            {q.options.map((o, i) => {
              const correct = q.answer.includes(o.id);
              return (
                <div key={o.id} className="flex items-start gap-2">
                  <button
                    type="button"
                    title="标记为正确答案"
                    onClick={() => toggleAnswer(o.id)}
                    className={cx(
                      'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center border text-sm font-semibold transition',
                      q.type === 'single' ? 'rounded-full' : 'rounded-md',
                      correct ? 'border-ok bg-ok text-white' : 'border-line hover:border-primary',
                    )}
                  >
                    {letterOf(i)}
                  </button>
                  <Textarea
                    rows={1}
                    value={o.text}
                    placeholder={`选项 ${letterOf(i)}`}
                    className="min-h-9 flex-1 resize-y"
                    onChange={(e) => update({ options: q.options.map((x) => (x.id === o.id ? { ...x, text: e.target.value } : x)) })}
                  />
                  <IconButton title="上移" className="hidden sm:inline-flex" onClick={() => moveOption(i, -1)} disabled={i === 0}>
                    <ArrowUp size={15} />
                  </IconButton>
                  <IconButton title="下移" className="hidden sm:inline-flex" onClick={() => moveOption(i, 1)} disabled={i === q.options.length - 1}>
                    <ArrowDown size={15} />
                  </IconButton>
                  <IconButton
                    title="删除选项"
                    className="mt-0.5 shrink-0"
                    onClick={() => update({ options: q.options.filter((x) => x.id !== o.id), answer: q.answer.filter((a) => a !== o.id) })}
                    disabled={q.options.length <= 2}
                  >
                    <Trash2 size={15} />
                  </IconButton>
                </div>
              );
            })}
            {q.options.length < 26 && (
              <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => update({ options: [...q.options, { id: uid(), text: '' }] })}>
                添加选项
              </Button>
            )}
          </div>
        )}

        {q.type === 'judge' && (
          <Field label="正确答案">
            <div className="flex gap-2">
              {[
                ['true', '正确 √'],
                ['false', '错误 ×'],
              ].map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => update({ answer: [v] })}
                  className={cx('rounded-theme border px-5 py-2 text-sm', q.answer[0] === v ? 'border-ok bg-ok text-white' : 'border-line hover:bg-surface2')}
                >
                  {label}
                </button>
              ))}
            </div>
          </Field>
        )}

        {q.type === 'fill' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">每空答案 · 多个等价答案用 | 分隔</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const n = Math.max(1, countBlanks(q.stem));
                  update({ answer: Array.from({ length: n }, (_, i) => q.answer[i] ?? '') });
                }}
              >
                按题干 ____ 数量生成
              </Button>
            </div>
            {q.answer.map((a, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-12 shrink-0 text-sm text-muted">第 {i + 1} 空</span>
                <Input value={a} placeholder="如：北京|Beijing" onChange={(e) => update({ answer: q.answer.map((x, j) => (j === i ? e.target.value : x)) })} />
                <IconButton title="删除" onClick={() => update({ answer: q.answer.filter((_, j) => j !== i) })} disabled={q.answer.length <= 1}>
                  <Trash2 size={15} />
                </IconButton>
              </div>
            ))}
            <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => update({ answer: [...q.answer, ''] })}>
              添加空
            </Button>
          </div>
        )}

        {q.type === 'subjective' && (
          <Field label="参考答案 / 采分点">
            <MarkdownField value={q.answer[0] ?? ''} onChange={(v) => update({ answer: [v] })} rows={4} />
          </Field>
        )}

        {q.type !== 'material' && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-fg">解析</span>
              <Button size="sm" variant="ghost" onClick={insertAnalysisTemplate}>
                插入模板
              </Button>
            </div>
            <MarkdownField value={q.analysis} onChange={(analysis) => update({ analysis })} rows={3} />
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="章节">
            <Select value={q.chapterId ?? ''} onChange={(e) => update({ chapterId: e.target.value || null })}>
              <option value="">未分类</option>
              {chapterOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="标签（逗号分隔）">
            <Input value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder="高频, 2024真题" />
          </Field>
          <Field label={`难度：${'★'.repeat(q.difficulty)}${'☆'.repeat(5 - q.difficulty)}`}>
            <input type="range" min={1} max={5} value={q.difficulty} onChange={(e) => update({ difficulty: Number(e.target.value) })} className="mt-2 w-full accent-[var(--primary)]" />
          </Field>
        </div>

        {(q.type === 'single' || q.type === 'multiple') && (
          <Toggle
            checked={q.allowShuffle}
            onChange={(v) => {
              setShuffleTouched(true);
              update({ allowShuffle: v });
            }}
            label="允许选项乱序"
          />
        )}
      </div>
    </Modal>
  );
}
