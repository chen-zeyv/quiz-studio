import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type QuestionType, type SessionKind } from '../db/types';
import { descendantChapterIds } from '../db/repo';
import { ORDER_LABEL, selectQuestions, type PracticeOrder, type PracticeFilter } from '../core/session';
import { startFilteredSession } from '../db/sessionService';
import { useUI } from '../store/ui';
import { flattenChapters } from './chapterUtils';
import { Button, Field, Input, Modal, Select, Toggle, cx, toast } from './ui';

const KINDS: { kind: SessionKind; label: string; desc: string }[] = [
  { kind: 'practice', label: '练习模式', desc: '逐题作答，提交后立即判分并显示解析' },
  { kind: 'memorize', label: '背题模式', desc: '直接显示答案与解析，适合考前速览' },
  { kind: 'exam', label: '模拟考试', desc: '随机组卷、计时，交卷后统一批改' },
];

const TYPES: QuestionType[] = ['single', 'multiple', 'judge', 'fill', 'subjective'];

export function PracticeSetup({
  open,
  onClose,
  bankId,
  initialKind = 'practice',
  initialChapterId,
}: {
  open: boolean;
  onClose: () => void;
  bankId: string;
  initialKind?: SessionKind;
  /** null=全部，'__none__'=未分类 */
  initialChapterId?: string | null;
}) {
  const { prefs, setPrefs, navigate } = useUI();
  const [kind, setKind] = useState<SessionKind>(initialKind);
  const [chapterId, setChapterId] = useState<string>('');
  const [tags, setTags] = useState<string[]>([]);
  const [types, setTypes] = useState<QuestionType[]>([]);
  const [order, setOrder] = useState<PracticeOrder>(prefs.defaultOrder);
  const [limit, setLimit] = useState(0);
  const [duration, setDuration] = useState(60);

  useEffect(() => {
    if (!open) return;
    setKind(initialKind);
    setChapterId(initialChapterId ?? '');
    setLimit(initialKind === 'exam' ? 50 : 0);
    setOrder(initialKind === 'exam' ? 'random' : prefs.defaultOrder);
  }, [open, initialKind, initialChapterId, prefs.defaultOrder]);

  const data = useLiveQuery(async () => {
    const [questions, chapters, stats] = await Promise.all([
      db.questions.where('bankId').equals(bankId).toArray(),
      db.chapters.where('bankId').equals(bankId).toArray(),
      db.stats.where('bankId').equals(bankId).toArray(),
    ]);
    return { questions, chapters, stats: new Map(stats.map((s) => [s.questionId, s])) };
  }, [bankId]);

  const allTags = useMemo(() => Array.from(new Set(data?.questions.flatMap((q) => q.tags) ?? [])).sort(), [data]);
  const chapterOptions = useMemo(() => flattenChapters(data?.chapters ?? []), [data]);

  const filter: PracticeFilter = useMemo(() => {
    let chapterIds: string[] | null = null;
    if (chapterId === '__none__') chapterIds = ['__none__'];
    else if (chapterId) chapterIds = descendantChapterIds(data?.chapters ?? [], chapterId);
    return { chapterIds, tags, types, order, limit };
  }, [chapterId, tags, types, order, limit, data]);

  const matched = useMemo(() => (data ? selectQuestions(data.questions, data.chapters, data.stats, { ...filter, limit: 0 }).length : 0), [data, filter]);

  const start = async () => {
    const chapterName = chapterId === '__none__' ? '未分类' : chapterOptions.find((c) => c.id === chapterId)?.label.trim();
    const bank = await db.banks.get(bankId);
    const title = [bank?.name, chapterName, kind === 'exam' ? '模拟考试' : kind === 'memorize' ? '背题' : ORDER_LABEL[order]].filter(Boolean).join(' · ');
    const s = await startFilteredSession(bankId, kind, filter, {
      title,
      shuffleOptions: prefs.shuffleOptions,
      durationMin: kind === 'exam' ? duration : 0,
    });
    if (!s) return toast('没有符合条件的题目', 'bad');
    if (kind !== 'exam') setPrefs({ defaultOrder: order });
    onClose();
    navigate({ name: 'session', sessionId: s.id });
  };

  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="开始刷题"
      width={640}
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted">
            符合条件 <b className="text-fg">{matched}</b> 题{limit > 0 && matched > limit && `，抽取 ${limit} 题`}
          </span>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={start} disabled={matched === 0}>
            开始
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-2 sm:grid-cols-3">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              onClick={() => {
                setKind(k.kind);
                if (k.kind === 'exam') {
                  setOrder('random');
                  if (!limit) setLimit(50);
                }
              }}
              className={cx('rounded-theme border p-3 text-left transition', kind === k.kind ? 'border-primary bg-primary-soft' : 'border-line hover:bg-surface2')}
            >
              <div className={cx('text-sm font-semibold', kind === k.kind && 'text-primary')}>{k.label}</div>
              <div className="mt-1 text-xs text-muted">{k.desc}</div>
            </button>
          ))}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="范围（章节）">
            <Select value={chapterId} onChange={(e) => setChapterId(e.target.value)}>
              <option value="">全部章节</option>
              <option value="__none__">未分类</option>
              {chapterOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="出题顺序">
            <Select value={order} onChange={(e) => setOrder(e.target.value as PracticeOrder)}>
              {(Object.keys(ORDER_LABEL) as PracticeOrder[]).map((o) => (
                <option key={o} value={o}>
                  {ORDER_LABEL[o]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="题量" hint="0 表示全部">
            <Input type="number" min={0} value={limit} onChange={(e) => setLimit(Math.max(0, Number(e.target.value) || 0))} />
          </Field>
          {kind === 'exam' && (
            <Field label="考试时长（分钟）" hint="0 表示不计时">
              <Input type="number" min={0} value={duration} onChange={(e) => setDuration(Math.max(0, Number(e.target.value) || 0))} />
            </Field>
          )}
        </div>

        <Field label="题型（不选=全部）">
          <div className="flex flex-wrap gap-1.5">
            {TYPES.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTypes(toggle(types, t))}
                className={cx('rounded-full border px-3 py-1 text-sm', types.includes(t) ? 'border-primary bg-primary-soft text-primary' : 'border-line hover:bg-surface2')}
              >
                {QUESTION_TYPE_LABEL[t]}
              </button>
            ))}
          </div>
        </Field>

        {allTags.length > 0 && (
          <Field label="标签（任一命中，不选=全部）">
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {allTags.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTags(toggle(tags, t))}
                  className={cx('rounded-full border px-2.5 py-0.5 text-xs', tags.includes(t) ? 'border-primary bg-primary-soft text-primary' : 'border-line hover:bg-surface2')}
                >
                  #{t}
                </button>
              ))}
            </div>
          </Field>
        )}

        {kind !== 'memorize' && (
          <Toggle
            checked={prefs.shuffleOptions}
            onChange={(v) => setPrefs({ shuffleOptions: v })}
            label="防背位置：随机打乱选项"
            hint="含“以上都对 / A和B”等选项的题目会自动保持原顺序"
          />
        )}
      </div>
    </Modal>
  );
}
