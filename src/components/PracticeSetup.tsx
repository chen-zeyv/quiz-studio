import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type QuestionType, type SessionKind } from '../db/types';
import { descendantChapterIds } from '../db/repo';
import { ORDER_LABEL, QUESTION_TYPE_ORDER, selectQuestions, type PracticeOrder, type PracticeFilter } from '../core/session';
import { triggerFeedback } from '../core/feedback';
import { startFilteredSession } from '../db/sessionService';
import { useUI } from '../store/ui';
import { flattenChapters } from './chapterUtils';
import { Button, Field, Modal, NumberInput, Select, Toggle, cx, toast } from './ui';

const KINDS: { kind: SessionKind; label: string }[] = [
  { kind: 'practice', label: '练习' },
  { kind: 'memorize', label: '背题' },
  { kind: 'exam', label: '模考' },
];

const TYPES: QuestionType[] = QUESTION_TYPE_ORDER;
const LIMIT_PRESETS = [0, 10, 20, 50] as const;
const DURATION_PRESETS = [0, 30, 60, 120] as const;
const SETUP_CACHE_KEY = 'quiz-studio-setup-cache-v1';

interface CachedSetup {
  order: PracticeOrder;
  limitMode: 'total' | 'byType';
  limit: number;
  customLimit: boolean;
  typeLimits: Partial<Record<QuestionType, number>>;
  groupByType: boolean;
  duration: number;
  customDuration: boolean;
  types: QuestionType[];
  tags: string[];
}

function loadCachedSetup(bankId: string, kind: SessionKind): CachedSetup | null {
  try {
    const raw = localStorage.getItem(SETUP_CACHE_KEY);
    if (!raw) return null;
    const all = JSON.parse(raw) as Record<string, CachedSetup>;
    return all[`${bankId}:${kind}`] ?? null;
  } catch {
    return null;
  }
}

function saveCachedSetup(bankId: string, kind: SessionKind, cfg: CachedSetup) {
  try {
    const raw = localStorage.getItem(SETUP_CACHE_KEY);
    const all = raw ? (JSON.parse(raw) as Record<string, CachedSetup>) : {};
    all[`${bankId}:${kind}`] = cfg;
    localStorage.setItem(SETUP_CACHE_KEY, JSON.stringify(all));
  } catch {
    // 隐私模式或存储受限时静默忽略
  }
}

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
  const [limitMode, setLimitMode] = useState<'total' | 'byType'>('total');
  const [limit, setLimit] = useState(0);
  const [customLimit, setCustomLimit] = useState(false);
  const [typeLimits, setTypeLimits] = useState<Partial<Record<QuestionType, number>>>({});
  const [groupByType, setGroupByType] = useState(initialKind === 'exam');
  const [duration, setDuration] = useState(60);
  const [customDuration, setCustomDuration] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const applyDefaultsForKind = useCallback(
    (targetKind: SessionKind) => {
      const cached = loadCachedSetup(bankId, targetKind);
      if (cached) {
        setOrder(cached.order);
        setLimitMode(cached.limitMode);
        setLimit(cached.limit);
        setCustomLimit(cached.customLimit);
        setTypeLimits(cached.typeLimits ?? {});
        setGroupByType(cached.groupByType);
        setDuration(cached.duration);
        setCustomDuration(cached.customDuration);
        setTypes(cached.types ?? []);
        setTags(cached.tags ?? []);
        return;
      }
      setTypes([]);
      setTags([]);
      setLimitMode('total');
      setLimit(targetKind === 'exam' ? 50 : 0);
      setCustomLimit(false);
      setTypeLimits({});
      setGroupByType(targetKind === 'exam');
      setDuration(60);
      setCustomDuration(false);
      setOrder(targetKind === 'exam' ? 'random' : prefs.defaultOrder);
    },
    [bankId, prefs.defaultOrder],
  );

  useEffect(() => {
    if (!open) return;
    setKind(initialKind);
    setChapterId(initialChapterId ?? '');
    applyDefaultsForKind(initialKind);
    setAdvancedOpen(false);
  }, [open, bankId, initialKind, initialChapterId, applyDefaultsForKind]);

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

  const baseFilter = useMemo(() => {
    let chapterIds: string[] | null = null;
    if (chapterId === '__none__') chapterIds = ['__none__'];
    else if (chapterId) chapterIds = descendantChapterIds(data?.chapters ?? [], chapterId);
    const validTags = tags.filter((t) => allTags.includes(t));
    return { chapterIds, tags: validTags, types: limitMode === 'byType' ? [] : types, order };
  }, [chapterId, tags, allTags, types, limitMode, order, data]);

  /** 当前筛选条件下各题型可用题数 */
  const availableByType = useMemo(() => {
    const counts = new Map<QuestionType, number>();
    if (!data) return counts;
    const ids = selectQuestions(data.questions, data.chapters, data.stats, { ...baseFilter, limit: 0 });
    const qmap = new Map(data.questions.map((q) => [q.id, q]));
    for (const id of ids) {
      const t = qmap.get(id)?.type;
      if (t && t !== 'material') counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return counts;
  }, [data, baseFilter]);

  const presentTypes = useMemo(() => TYPES.filter((t) => (availableByType.get(t) ?? 0) > 0), [availableByType]);

  /** 有效题型配额（自动钳制在当前可用题数范围内） */
  const effectiveTypeLimits = useMemo(() => {
    const out: Partial<Record<QuestionType, number>> = {};
    for (const t of presentTypes) {
      const avail = availableByType.get(t) ?? 0;
      const raw = typeLimits[t] ?? 0;
      out[t] = Math.max(0, Math.min(avail, Math.floor(raw)));
    }
    return out;
  }, [presentTypes, availableByType, typeLimits]);

  const switchLimitMode = (nextMode: 'total' | 'byType') => {
    triggerFeedback('tap');
    setLimitMode(nextMode);
    if (nextMode === 'byType') {
      const hasAny = presentTypes.some((t) => (typeLimits[t] ?? 0) > 0);
      if (!hasAny) {
        const defaults: Partial<Record<QuestionType, number>> = {};
        for (const t of presentTypes) {
          const avail = availableByType.get(t) ?? 0;
          const cap = kind === 'exam' ? (t === 'single' ? 20 : t === 'multiple' ? 10 : t === 'judge' ? 10 : 5) : avail;
          defaults[t] = Math.min(avail, cap);
        }
        setTypeLimits(defaults);
      }
      setGroupByType(true);
    }
  };

  const filter: PracticeFilter = useMemo(
    () => ({
      ...baseFilter,
      limit: limitMode === 'byType' ? 0 : limit,
      typeLimits: limitMode === 'byType' ? effectiveTypeLimits : undefined,
      groupByType,
    }),
    [baseFilter, limitMode, limit, effectiveTypeLimits, groupByType],
  );

  const matched = useMemo(() => {
    let sum = 0;
    for (const c of availableByType.values()) sum += c;
    return sum;
  }, [availableByType]);

  const plannedCount = useMemo(() => {
    if (limitMode === 'byType') {
      return presentTypes.reduce((sum, t) => sum + (effectiveTypeLimits[t] ?? 0), 0);
    }
    return limit > 0 ? Math.min(matched, limit) : matched;
  }, [limitMode, presentTypes, effectiveTypeLimits, limit, matched]);

  const advancedCount = (limitMode === 'total' ? types.length : 0) + tags.filter((t) => allTags.includes(t)).length;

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
    // 记忆本题库该模式的配置，下次打开自动作为默认设置
    saveCachedSetup(bankId, kind, {
      order,
      limitMode,
      limit,
      customLimit,
      typeLimits: effectiveTypeLimits,
      groupByType,
      duration,
      customDuration,
      types,
      tags: tags.filter((t) => allTags.includes(t)),
    });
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
      width={560}
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted tabular-nums">
            {limitMode === 'byType' ? (
              <>
                共抽取 <b className="text-fg">{plannedCount}</b> 题
              </>
            ) : (
              <>
                共 <b className="text-fg">{matched}</b> 题{limit > 0 && matched > limit && `，抽取 ${limit} 题`}
              </>
            )}
          </span>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" onClick={start} disabled={plannedCount === 0}>
            开始
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-surface2 p-1">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              onClick={() => {
                triggerFeedback('tap');
                setKind(k.kind);
                applyDefaultsForKind(k.kind);
              }}
              className={cx(
                'rounded-md py-1.5 text-sm font-medium transition-colors',
                kind === k.kind ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg',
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
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted">题量</span>
            {presentTypes.length >= 2 && (
              <div className="flex gap-0.5 rounded-lg bg-surface2 p-0.5 text-[11px]">
                {(
                  [
                    ['total', '按总量'],
                    ['byType', '按题型配额'],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => switchLimitMode(m)}
                    className={cx(
                      'rounded-md px-2 py-0.5 font-medium transition-colors',
                      limitMode === m ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {limitMode === 'total' ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {LIMIT_PRESETS.map((n) => {
                const active = !customLimit && limit === n;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => {
                      triggerFeedback('tap');
                      setCustomLimit(false);
                      setLimit(n);
                    }}
                    className={cx(
                      'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                      active ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted hover:text-fg',
                    )}
                  >
                    {n === 0 ? '全部' : `${n} 题`}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setCustomLimit(true)}
                className={cx(
                  'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                  customLimit ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted hover:text-fg',
                )}
              >
                自定义
              </button>
              {customLimit && (
                <NumberInput
                  min={0}
                  max={Math.max(1, matched)}
                  value={limit}
                  onValueChange={setLimit}
                  className="!h-8 !w-24 text-xs"
                  placeholder="题数"
                />
              )}
            </div>
          ) : (
            <div className="space-y-2 rounded-xl border border-line/70 bg-bg/50 p-3">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {presentTypes.map((t) => {
                  const avail = availableByType.get(t) ?? 0;
                  const val = effectiveTypeLimits[t] ?? 0;
                  return (
                    <label key={t} className="block space-y-1">
                      <span className="flex items-center justify-between text-xs text-muted tabular-nums">
                        <span className="font-medium text-fg">{QUESTION_TYPE_LABEL[t]}</span>
                        <span>共 {avail}</span>
                      </span>
                      <NumberInput
                        min={0}
                        max={avail}
                        value={val}
                        onValueChange={(v) => setTypeLimits((prev) => ({ ...prev, [t]: v }))}
                        className="!h-8.5 px-2.5 text-sm tabular-nums"
                      />
                    </label>
                  );
                })}
              </div>
              <div className="flex items-center justify-end gap-2 pt-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    const all: Partial<Record<QuestionType, number>> = {};
                    presentTypes.forEach((t) => (all[t] = availableByType.get(t) ?? 0));
                    setTypeLimits(all);
                  }}
                  className="text-primary hover:underline"
                >
                  全部拉满
                </button>
                <span className="text-line">|</span>
                <button
                  type="button"
                  onClick={() => {
                    const zero: Partial<Record<QuestionType, number>> = {};
                    presentTypes.forEach((t) => (zero[t] = 0));
                    setTypeLimits(zero);
                  }}
                  className="text-muted hover:text-fg"
                >
                  清零
                </button>
              </div>
            </div>
          )}
        </div>

        {presentTypes.length >= 2 && (
          <div className="border-t border-line/60 pt-1">
            <Toggle
              checked={groupByType}
              onChange={setGroupByType}
              label="按题型集中分布"
              hint="按 单选 → 多选 → 判断 → 填空 → 简答 分段排布，各题型内仍遵循上方顺序"
            />
          </div>
        )}

        {kind === 'exam' && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-muted">考试时长</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {DURATION_PRESETS.map((m) => {
                const active = !customDuration && duration === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      triggerFeedback('tap');
                      setCustomDuration(false);
                      setDuration(m);
                    }}
                    className={cx(
                      'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                      active ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted hover:text-fg',
                    )}
                  >
                    {m === 0 ? '不计时' : `${m} 分钟`}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setCustomDuration(true)}
                className={cx(
                  'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                  customDuration ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted hover:text-fg',
                )}
              >
                自定义
              </button>
              {customDuration && (
                <NumberInput
                  min={0}
                  max={600}
                  value={duration}
                  onValueChange={setDuration}
                  className="!h-8 !w-24 text-xs"
                  placeholder="分钟"
                />
              )}
            </div>
          </div>
        )}

        {/* 二级折叠区：题型、标签与乱序选项 */}
        <div className="border-t border-line/70 pt-3">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="flex w-full items-center justify-between py-1 text-xs font-medium text-muted hover:text-fg"
          >
            <span className="flex items-center gap-1.5">
              {advancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {limitMode === 'byType' ? '标签与选项设置' : '题型、标签与选项设置'}
              {advancedCount > 0 && <span className="text-primary">（已选 {advancedCount}）</span>}
            </span>
            <span>{advancedOpen ? '收起' : '展开'}</span>
          </button>

          {advancedOpen && (
            <div className="mt-3 space-y-3.5">
              {limitMode === 'total' && (
                <div className="space-y-1.5">
                  <div className="text-xs text-muted">题型</div>
                  <div className="flex flex-wrap gap-1.5">
                    {TYPES.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTypes(toggle(types, t))}
                        className={cx(
                          'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                          types.includes(t) ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted hover:text-fg',
                        )}
                      >
                        {QUESTION_TYPE_LABEL[t]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {allTags.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs text-muted">标签</div>
                  <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                    {allTags.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTags(toggle(tags, t))}
                        className={cx(
                          'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                          tags.includes(t) ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted hover:text-fg',
                        )}
                      >
                        #{t}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {kind !== 'memorize' && (
                <div className="divide-y divide-line/60 border-t border-line/60 pt-1">
                  <Toggle checked={prefs.shuffleOptions} onChange={(v) => setPrefs({ shuffleOptions: v })} label="随机打乱选项" />
                  {kind === 'practice' && (
                    <Toggle checked={!!prefs.instantSubmit} onChange={(v) => setPrefs({ instantSubmit: v })} label="单选/判断点选即判" />
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
