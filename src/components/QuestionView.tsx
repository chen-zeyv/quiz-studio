import { memo, useEffect, useMemo, useState } from 'react';
import { Ban, BookOpen, Check, ChevronDown, ChevronRight, ChevronUp, RotateCcw, Sparkles, X } from 'lucide-react';
import { DEFAULT_GRADING, QUESTION_TYPE_LABEL, type GradingRules, type Option, type Question, type SelfGrade } from '../db/types';
import { letterOf } from '../core/shuffle';
import { blankAlternatives, gradeFillBlanks } from '../core/grading';
import { parseAnalysisSections, SECTION_ORDER, type AnalysisSection } from '../core/analysis';
import { triggerFeedback } from '../core/feedback';
import { RichText } from './RichText';
import { Badge, Textarea, cx } from './ui';

export interface QuestionViewProps {
  question: Question;
  parent?: Question | null;
  /** 选项显示顺序（option id 列表） */
  order?: string[];
  response: string[];
  onChange?: (r: string[]) => void;
  /** 显示对错与答案 */
  reveal: boolean;
  /** 显示解析（默认随 reveal） */
  showAnalysis?: boolean;
  /**
   * 解析默认是否展开（默认 true）。
   * 答错时展开、答对时折叠：由调用方按判分结果传入。
   */
  analysisDefaultOpen?: boolean;
  /** 背题口诀速背模式：有结构化分块时优先聚焦展示考点/口诀/易错点，正文按需展开 */
  compactMemorize?: boolean;
  /** 切题方向，用于左右滑入微动效 */
  slideDir?: 'next' | 'prev';
  /** 键盘上下键当前高亮的选项索引（从 0 开始） */
  focusedIndex?: number | null;
  disabled?: boolean;
  eliminated?: Set<string>;
  onToggleEliminate?: (optionId: string) => void;
  selfGrade?: SelfGrade | null;
  onSelfGrade?: (g: SelfGrade) => void;
  gradingRules?: GradingRules;
  /** 练习模式下开启正确选项柔和扫光 */
  celebrate?: boolean;
  index?: number;
  fontSize?: number;
}

export function orderedOptions(q: Question, order?: string[]): Option[] {
  if (!order || order.length !== q.options.length) return q.options;
  const map = new Map(q.options.map((o) => [o.id, o]));
  const out = order.map((id) => map.get(id)).filter((o): o is Option => !!o);
  return out.length === q.options.length ? out : q.options;
}

/** 正确答案的可读文本（按当前显示顺序的字母） */
export function answerLabel(q: Question, order?: string[]): string {
  switch (q.type) {
    case 'single':
    case 'multiple': {
      const opts = orderedOptions(q, order);
      return opts
        .map((o, i) => (q.answer.includes(o.id) ? letterOf(i) : null))
        .filter(Boolean)
        .join('');
    }
    case 'judge':
      return q.answer[0] === 'true' ? '正确 √' : '错误 ×';
    case 'fill':
      return q.answer.map((a, i) => `(${i + 1}) ${blankAlternatives(a).join(' / ')}`).join('　');
    default:
      return '';
  }
}

const LEAK_FALSE_PREFIX = /(?:图|表|式|第|选项|维生素|附录|方案)\s*$/;
const LEAK_ANY_CHOICE = /[（(\[【]\s*([A-Ha-hＡ-Ｈａ-ｈ](?:[\s,，、]*[A-Ha-hＡ-Ｈａ-ｈ])*)\s*[)）\]】]/g;
const LEAK_LINE_END_JUDGE = /[（(\[【]\s*(对|错|正确|错误|√|×|✓|✗|✔|✘|T|F|t|f|是|否)\s*[)）\]】](\s*[。？?！!．.]?)(?=\s*(?:\n|$))/;
const LEAK_JUDGE_TRUE = /^(对|正确|√|✓|✔|t|是)$/i;
const LEAK_JUDGE_FALSE = /^(错|错误|×|✗|✘|f|否)$/i;

/** 作答前兜底遮盖旧题库中遗留在题干括号里的答案（兼容句尾、多行题干首行尾及句中唯一匹配），避免刷题泄题 */
export function maskLeakedStemAnswer(q: Question, stem: string): string {
  if (q.type === 'single' || q.type === 'multiple') {
    const ansLetters = q.options
      .map((o, idx) => (q.answer.includes(o.id) ? letterOf(idx) : null))
      .filter((x): x is string => !!x)
      .sort()
      .join('');
    if (!ansLetters) return stem;
    const matches = Array.from(stem.matchAll(LEAK_ANY_CHOICE)).filter((m) => {
      const idx = m.index ?? 0;
      if (LEAK_FALSE_PREFIX.test(stem.slice(0, idx))) return false;
      const normLetters = Array.from(
        new Set(
          m[1]
            .replace(/[Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
            .toUpperCase()
            .replace(/[^A-H]/g, '')
            .split(''),
        ),
      )
        .sort()
        .join('');
      return normLetters === ansLetters;
    });
    if (matches.length === 1 && matches[0].index !== undefined) {
      const m = matches[0];
      return `${stem.slice(0, m.index)}（　）${stem.slice(m.index + m[0].length)}`;
    }
    if (matches.length > 1) {
      const endOne = matches.find((m) => m.index !== undefined && /^\s*[。？?！!：:．.]?\s*(?:\n|$)/.test(stem.slice(m.index + m[0].length)));
      if (endOne && endOne.index !== undefined) {
        return `${stem.slice(0, endOne.index)}（　）${stem.slice(endOne.index + endOne[0].length)}`;
      }
    }
  } else if (q.type === 'judge') {
    const m = stem.match(LEAK_LINE_END_JUDGE);
    if (m && m.index !== undefined) {
      const expected = q.answer[0];
      const matchedAns = LEAK_JUDGE_TRUE.test(m[1]) ? 'true' : LEAK_JUDGE_FALSE.test(m[1]) ? 'false' : null;
      if (!expected || matchedAns === expected) {
        return `${stem.slice(0, m.index)}（　）${m[2] ?? ''}${stem.slice(m.index + m[0].length)}`;
      }
    }
  }
  return stem;
}

export const QuestionView = memo(function QuestionView({
  question: q,
  parent,
  order,
  response,
  onChange,
  reveal,
  showAnalysis,
  analysisDefaultOpen = true,
  compactMemorize = false,
  slideDir = 'next',
  focusedIndex = null,
  disabled,
  eliminated,
  onToggleEliminate,
  selfGrade,
  onSelfGrade,
  gradingRules = DEFAULT_GRADING,
  celebrate = false,
  index,
  fontSize = 16,
}: QuestionViewProps) {
  const [materialOpen, setMaterialOpen] = useState(true);
  const [showFullInCompact, setShowFullInCompact] = useState(false);
  const locked = disabled || reveal;
  const analysisVisible = showAnalysis ?? reveal;

  useEffect(() => {
    setShowFullInCompact(false);
  }, [q.id, compactMemorize]);

  useEffect(() => {
    if (focusedIndex === null || focusedIndex === undefined || reveal) return;
    const el = document.querySelector(`[data-qv-id="${q.id}"][data-opt-index="${focusedIndex}"]`);
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' });
  }, [focusedIndex, q.id, reveal]);

  // ── 乱序字母对照映射（原序字母 → 当前显示字母） ──
  const displayedOptions = useMemo(() => orderedOptions(q, order), [q, order]);
  const shuffleMapping = useMemo(() => {
    if (q.type !== 'single' && q.type !== 'multiple') return null;
    if (!order || order.length !== q.options.length) return null;
    const isShuffled = order.some((id, i) => q.options[i]?.id !== id);
    if (!isShuffled) return null;
    const curIndexOf = new Map(displayedOptions.map((o, i) => [o.id, i]));
    const origIndexOf = new Map(q.options.map((o, i) => [o.id, i]));
    const pairs = q.options.map((o, origIdx) => {
      const curIdx = curIndexOf.get(o.id) ?? origIdx;
      return { orig: letterOf(origIdx), cur: letterOf(curIdx) };
    });
    return { pairs, origIndexOf };
  }, [q, order, displayedOptions]);

  // ── 解析：结构化分块 + 长解析折叠 ──
  const analysisText = q.analysis.trim();
  const parsed = useMemo(() => parseAnalysisSections(analysisText), [analysisText]);
  /** 按固定顺序渲染：考点 → 记忆口诀 → 易错点 → 举一反三；内容为空的分类不渲染 */
  const orderedSections = useMemo(() => {
    const byKind = new Map(parsed.sections.map((s) => [s.kind, s]));
    return SECTION_ORDER.map((kind) => byKind.get(kind)).filter((s): s is AnalysisSection => !!s && s.text.trim() !== '');
  }, [parsed]);
  const hasMnemonic = orderedSections.some((s) => s.kind === 'mnemonic');
  const nonEmptyLines = analysisText === '' ? 0 : analysisText.split('\n').filter((l) => l.trim() !== '').length;
  /** 长解析判定：字数超 220 或非空行数超 4 */
  const isLongAnalysis = analysisText.length > 220 || nonEmptyLines > 4;
  const hasAnalysisBody = parsed.body.trim() !== '';
  /** 有正文或有任意分块，才认为“有解析内容”（空模板不算） */
  const hasAnalysisContent = hasAnalysisBody || orderedSections.length > 0;
  /** 口诀速背精简态：开启 compactMemorize 且本题存在结构化分块时生效 */
  const compactActive = compactMemorize && orderedSections.length > 0 && !showFullInCompact;
  /** 长解析且有内容即可折叠：纯结构化（只有卡片没有正文）同样遵守答对默认折叠 */
  const collapsible = !compactActive && isLongAnalysis && hasAnalysisContent;

  const [analysisOpen, setAnalysisOpen] = useState(analysisDefaultOpen);
  useEffect(() => {
    setAnalysisOpen(analysisDefaultOpen);
  }, [q.id, analysisDefaultOpen]);
  const collapsedPreview = collapsible && !analysisOpen;
  const toggleAnalysis = () => setAnalysisOpen((v) => !v);
  const toggleLabel = analysisOpen ? '收起' : hasMnemonic ? '展开全文（含口诀）' : '展开全文';

  const pick = (id: string) => {
    if (locked || !onChange) return;
    triggerFeedback('tap');
    if (q.type === 'multiple') onChange(response.includes(id) ? response.filter((r) => r !== id) : [...response, id]);
    else onChange([id]);
  };

  return (
    <div className={cx(slideDir === 'prev' ? 'animate-slide-prev' : 'animate-slide-next', 'space-y-4')} style={{ fontSize }}>
      {parent && (
        <div className="rounded-theme border border-line bg-surface2">
          <button type="button" className="flex w-full items-center gap-1.5 px-4 py-2 text-sm font-medium text-muted" onClick={() => setMaterialOpen((v) => !v)}>
            {materialOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />} 材料
          </button>
          {materialOpen && (
            <div className="max-h-[45vh] overflow-y-auto px-4 pb-3">
              <RichText text={parent.stem} />
            </div>
          )}
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Badge tone="primary">{QUESTION_TYPE_LABEL[q.type]}</Badge>
          {index !== undefined && <span className="text-xs font-medium text-muted tabular-nums">第 {index + 1} 题</span>}
        </div>
        <div className="min-w-0">
          <RichText text={reveal ? q.stem : maskLeakedStemAnswer(q, q.stem)} />
        </div>
      </div>

      {(q.type === 'single' || q.type === 'multiple') && (
        <div className="space-y-2">
          {displayedOptions.map((o, i) => {
            const selected = response.includes(o.id);
            const isAnswer = q.answer.includes(o.id);
            const elim = eliminated?.has(o.id) && !reveal;
            const focused = !reveal && !locked && focusedIndex === i;
            const origIdx = shuffleMapping?.origIndexOf.get(o.id);
            let state = 'border-line bg-surface hover:border-primary/40 hover:bg-bg/50';
            if (selected && !reveal) state = 'border-primary bg-primary-soft/75 ring-2 ring-primary/15';
            if (reveal && isAnswer) state = 'border-ok/80 bg-ok-soft';
            if (reveal && selected && !isAnswer) state = 'border-bad/80 bg-bad-soft';
            if (reveal && !isAnswer && !selected) state = 'border-line/70 bg-surface opacity-60';
            return (
              <div
                key={o.id}
                role="button"
                tabIndex={-1}
                data-qv-id={q.id}
                data-opt-index={i}
                data-locked={locked ? 'true' : 'false'}
                style={{ '--opt-i': i } as React.CSSProperties}
                onClick={() => pick(o.id)}
                onContextMenu={(e) => {
                  if (!onToggleEliminate || reveal) return;
                  e.preventDefault();
                  onToggleEliminate(o.id);
                }}
                className={cx(
                  'option-item group relative flex min-h-[54px] items-center gap-3.5 rounded-2xl border px-4 py-3.5',
                  !locked && 'cursor-pointer',
                  state,
                  focused && 'border-primary ring-2 ring-primary/45 ring-offset-1 ring-offset-surface',
                  celebrate && reveal && isAnswer && selected && 'option-ok-pulse',
                  elim && 'option-eliminated',
                )}
                title={!reveal && onToggleEliminate ? '右键或点右侧图标：排除 / 恢复此选项' : undefined}
              >
                <span
                  className={cx(
                    'flex h-7 w-7 shrink-0 items-center justify-center border text-[0.82em] font-semibold transition-colors duration-150',
                    q.type === 'multiple' ? 'rounded-lg' : 'rounded-full',
                    selected && !reveal && 'border-primary bg-primary text-primary-fg',
                    reveal && isAnswer && 'border-ok bg-ok text-white',
                    reveal && selected && !isAnswer && 'border-bad bg-bad text-white',
                    !selected && !(reveal && isAnswer) && 'border-line bg-bg/70 text-muted',
                  )}
                >
                  {reveal && isAnswer ? <Check size={14} /> : reveal && selected ? <X size={14} /> : letterOf(i)}
                </span>
                <div className="option-text min-w-0 flex-1">
                  <RichText text={o.text} inline />
                </div>
                {reveal && isAnswer && (
                  <span className="shrink-0 rounded-full bg-ok/15 px-2 py-0.5 text-[11px] font-semibold text-ok">
                    {selected ? '选对了' : '正确答案'}
                  </span>
                )}
                {reveal && selected && !isAnswer && (
                  <span className="shrink-0 rounded-full bg-bad/15 px-2 py-0.5 text-[11px] font-semibold text-bad">你的选择</span>
                )}
                {!reveal && onToggleEliminate && (
                  <button
                    type="button"
                    title={elim ? '恢复此选项' : '排除此选项'}
                    aria-label={elim ? '恢复此选项' : '排除此选项'}
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerFeedback('tap');
                      onToggleEliminate(o.id);
                    }}
                    className={cx(
                      'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition hover:bg-surface2 hover:text-fg',
                      elim ? 'opacity-100' : 'opacity-50 sm:opacity-0 sm:group-hover:opacity-100',
                    )}
                  >
                    {elim ? <RotateCcw size={14} /> : <Ban size={14} />}
                  </button>
                )}
                {reveal && origIdx !== undefined && origIdx !== i && (
                  <span className="shrink-0 rounded bg-surface2 px-1.5 py-0.5 text-[11px] text-muted tabular-nums" title="该选项在原题中的字母序号">
                    原{letterOf(origIdx)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {q.type === 'judge' && (
        <div className="flex gap-3">
          {[
            ['true', '正确', '√'],
            ['false', '错误', '×'],
          ].map(([v, label, mark], i) => {
            const selected = response[0] === v;
            const isAnswer = q.answer[0] === v;
            const focused = !reveal && !locked && focusedIndex === i;
            return (
              <button
                key={v}
                type="button"
                data-qv-id={q.id}
                data-opt-index={i}
                disabled={locked}
                onClick={() => pick(v)}
                className={cx(
                  'flex flex-1 items-center justify-center gap-2 rounded-theme border px-5 py-3 font-medium transition-colors sm:flex-none sm:min-w-32',
                  selected && !reveal && 'border-primary bg-primary-soft text-primary',
                  reveal && isAnswer && 'border-ok bg-ok-soft text-ok',
                  reveal && selected && !isAnswer && 'border-bad bg-bad-soft text-bad',
                  !selected && !(reveal && isAnswer) && 'border-line hover:bg-surface2',
                  focused && 'border-primary ring-2 ring-primary/45 ring-offset-1 ring-offset-surface',
                )}
              >
                <span className="hidden text-xs text-muted sm:inline">{i + 1}</span> {mark} {label}
              </button>
            );
          })}
        </div>
      )}

      {q.type === 'fill' && (() => {
        const fillFlags = reveal ? gradeFillBlanks(q, response, gradingRules) : [];
        return (
          <div className="space-y-2.5">
            {q.answer.map((ans, i) => {
              const alts = blankAlternatives(ans);
              const blankOk = reveal && !!fillFlags[i];
              return (
                <div key={i} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="w-14 shrink-0 text-[0.85em] text-muted">第 {i + 1} 空</span>
                    <div className="relative min-w-0 flex-1">
                      <input
                        value={response[i] ?? ''}
                        disabled={locked}
                        data-fill-index={i}
                        onChange={(e) => {
                          const next = q.answer.map((_, j) => response[j] ?? '');
                          next[i] = e.target.value;
                          onChange?.(next);
                        }}
                        className={cx(
                          'h-10.5 w-full rounded-theme border px-3 pr-8 text-[0.95em] transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 sm:h-10',
                          reveal
                            ? blankOk
                              ? 'border-ok/80 bg-ok-soft/60 text-ok font-medium'
                              : 'border-bad/80 bg-bad-soft/60 text-bad'
                            : 'border-line bg-surface',
                        )}
                        placeholder="输入答案"
                      />
                      {reveal && (
                        <span className={cx('pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2', blankOk ? 'text-ok' : 'text-bad')}>
                          {blankOk ? <Check size={15} /> : <X size={15} />}
                        </span>
                      )}
                    </div>
                  </div>
                  {reveal && !blankOk && (
                    <div className="pl-16 text-[0.84em] text-ok">参考答案：{alts.join(' / ')}</div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })()}

      {q.type === 'subjective' && (
        <div className="space-y-3">
          <Textarea
            rows={6}
            value={response[0] ?? ''}
            disabled={locked}
            onChange={(e) => onChange?.([e.target.value])}
            placeholder="写下你的作答（可留空，直接查看参考答案后自评）"
            className="text-[0.95em]"
          />
          {reveal && (
            <div className="rounded-theme border border-ok/40 bg-ok-soft/60 px-4 py-3">
              <div className="mb-1 text-[0.85em] font-semibold text-ok">参考答案</div>
              <RichText text={q.answer[0] || '（未提供参考答案）'} />
            </div>
          )}
          {reveal && onSelfGrade && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted">对照参考答案自评：</span>
              {(
                [
                  ['right', '完全掌握', 'ok'],
                  ['partial', '部分正确', 'warn'],
                  ['wrong', '没答出', 'bad'],
                ] as const
              ).map(([g, label, tone], i) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => onSelfGrade(g)}
                  className={cx(
                    'inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm transition',
                    selfGrade === g
                      ? tone === 'ok'
                        ? 'border-ok bg-ok text-white'
                        : tone === 'warn'
                          ? 'border-warn bg-warn text-white'
                          : 'border-bad bg-bad text-white'
                      : 'border-line hover:bg-surface2',
                  )}
                >
                  <span className="hidden text-xs opacity-70 sm:inline">{i + 1}</span>
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {reveal && (q.type === 'single' || q.type === 'multiple' || q.type === 'judge') && (
        <div className="text-[0.9em]">
          <span className="text-muted">正确答案：</span>
          <span className="font-semibold text-ok">{answerLabel(q, order)}</span>
        </div>
      )}

      {/* 解析：支持口诀速背精简视图、长解析折叠、结构化分块与乱序字母智能对照 */}
      {analysisVisible && hasAnalysisContent && (
        <div className="animate-expand-in rounded-2xl border border-line/80 bg-bg/75 px-4 py-4">
          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[0.85em] font-semibold text-primary">
            <span className="inline-flex items-center gap-1.5">
              {compactActive ? <Sparkles size={14} /> : <BookOpen size={14} />}
              {compactActive ? '速背要点' : '解析'}
            </span>
            {shuffleMapping && (
              <span className="ml-auto flex flex-wrap items-center gap-1 text-[0.78em] font-normal text-muted">
                <span>乱序对照：</span>
                {shuffleMapping.pairs.map((p) => (
                  <span key={p.orig} className="rounded bg-surface/80 px-1.5 py-0.5 font-mono text-[11px] text-fg">
                    原{p.orig}→现{p.cur}
                  </span>
                ))}
              </span>
            )}
          </div>

          {/* 正文：口诀速背模式下隐藏冗长正文，仅聚焦结构化分块 */}
          {!compactActive && hasAnalysisBody && (
            <div className="relative">
              <div className={cx(collapsedPreview && 'max-h-[4.8em] overflow-hidden')}>
                <RichText text={parsed.body} />
              </div>
              {collapsedPreview && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-bg/95 to-transparent" />}
            </div>
          )}

          {/* 结构化分块：考点 → 记忆口诀 → 易错点 → 举一反三 */}
          {!collapsedPreview && orderedSections.length > 0 && (
            <div className={cx('space-y-1', !compactActive && hasAnalysisBody && 'mt-1.5 border-t border-line/50 pt-1.5')}>
              {orderedSections.map((s) => (
                <AnalysisSectionRow key={s.kind} section={s} />
              ))}
            </div>
          )}

          {compactActive && hasAnalysisBody && (
            <button
              type="button"
              onClick={() => setShowFullInCompact(true)}
              className="mt-2 inline-flex items-center gap-1 text-[0.85em] font-medium text-primary hover:underline"
            >
              <ChevronDown size={14} /> 查看完整解析正文
            </button>
          )}

          {collapsible && (
            <button
              type="button"
              onClick={toggleAnalysis}
              className="mt-2 inline-flex items-center gap-1 text-[0.85em] font-medium text-primary hover:underline"
            >
              {analysisOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              {toggleLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

/** 结构化解析的一行：左侧细线 + 短标签 + 内容，保持紧凑，不再用独立卡片 */
const SECTION_TONE: Record<AnalysisSection['kind'], { pill: string; wrap: string }> = {
  term: { pill: 'bg-primary-soft text-primary', wrap: 'bg-surface/80' },
  mnemonic: { pill: 'bg-primary-soft text-primary ring-1 ring-primary/20', wrap: 'border border-primary/20 bg-surface' },
  pitfall: { pill: 'bg-warn-soft text-warn', wrap: 'bg-warn-soft/35' },
  extend: { pill: 'bg-surface2 text-muted', wrap: 'bg-surface/70' },
};

function AnalysisSectionRow({ section }: { section: AnalysisSection }) {
  const tone = SECTION_TONE[section.kind];
  return (
    <div className={cx('flex items-start gap-2.5 rounded-xl px-3 py-2', tone.wrap)}>
      <span className={cx('mt-0.5 shrink-0 rounded-md px-2 py-0.5 text-[0.74em] font-bold leading-none', tone.pill)}>{section.title}</span>
      <div className={cx('min-w-0 flex-1 text-[0.93em]', section.kind === 'mnemonic' && 'font-semibold text-fg')}>
        <RichText text={section.text} className="[&_p]:my-0 [&_p]:leading-6" />
      </div>
    </div>
  );
}
