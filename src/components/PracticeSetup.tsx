import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type QuestionType, type SessionKind } from '../db/types';
import { descendantChapterIds } from '../db/repo';
import { ORDER_LABEL, selectQuestions, type PracticeOrder, type PracticeFilter } from '../core/session';
import { triggerFeedback } from '../core/feedback';
import { startFilteredSession } from '../db/sessionService';
import { useUI } from '../store/ui';
import { flattenChapters } from './chapterUtils';
import { Button, Field, Input, Modal, Select, Toggle, cx, toast } from './ui';

const KINDS: { kind: SessionKind; label: string }[] = [
  { kind: 'practice', label: '练习' },
  { kind: 'memorize', label: '背题' },
  { kind: 'exam', label: '模考' },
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
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-1.5 rounded-theme bg-surface2 p-1">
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
              className={cx(
                'rounded-theme py-2 text-sm font-medium transition-colors',
                kind === k.kind ? 'bg-surface text-primary shadow-2xs' : 'text-muted hover:text-fg',
              )}
            >
              {k.label}
            </button>
          ))}
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="章节">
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
          <Field label="顺序">
            <Select value={order} onChange={(e) => setOrder(e.target.value as PracticeOrder)}>
              {(Object.keys(ORDER_LABEL) as PracticeOrder[]).map((o) => (
                <option key={o} value={o}>
                  {ORDER_LABEL[o]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="题量（0 = 全部）">
            <div className="space-y-1.5">
              <Input type="number" min={0} value={limit} onChange={(e) => setLimit(Math.max(0, Number(e.target.value) || 0))} />
              <div className="flex flex-wrap gap-1.5">
                {([0, 10, 20, 50] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => {
                      triggerFeedback('tap');
                      setLimit(n);
                    }}
                    className={cx(
                      'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                      limit === n ? 'border-primary bg-primary-soft font-medium text-primary' : 'border-line text-muted hover:bg-surface2',
                    )}
                  >
                    {n === 0 ? '全部' : `${n} 题`}
                  </button>
                ))}
              </div>
            </div>
          </Field>
          {kind === 'exam' && (
            <Field label="时长（分钟，0 = 不计时）">
              <div className="space-y-1.5">
                <Input type="number" min={0} value={duration} onChange={(e) => setDuration(Math.max(0, Number(e.target.value) || 0))} />
                <div className="flex flex-wrap gap-1.5">
                  {([0, 30, 60, 120] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        triggerFeedback('tap');
                        setDuration(m);
                      }}
                      className={cx(
                        'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                        duration === m ? 'border-primary bg-primary-soft font-medium text-primary' : 'border-line text-muted hover:bg-surface2',
                      )}
                    >
                      {m === 0 ? '不计时' : `${m} 分钟`}
                    </button>
                  ))}
                </div>
              </div>
            </Field>
          )}
        </div>

        <Field label="题型">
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
          <Field label="标签">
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
          <Toggle checked={prefs.shuffleOptions} onChange={(v) => setPrefs({ shuffleOptions: v })} label="随机打乱选项" />
        )}
      </div>
    </Modal>
  );
}
