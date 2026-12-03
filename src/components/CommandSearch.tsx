import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, BookOpen, CircleAlert, CornerDownLeft, Library, Play, Search, Settings, Star, X } from 'lucide-react';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type Bank, type Question } from '../db/types';
import { startListSession } from '../db/sessionService';
import { triggerFeedback } from '../core/feedback';
import { useUI, type Route } from '../store/ui';
import { Badge, Button, IconButton, Kbd, cx, useModalLayer } from './ui';

interface SearchData {
  banks: Bank[];
  bankMap: Map<string, Bank>;
  questions: Question[];
}

const QUICK_ROUTES: { id: string; label: string; route: Route; icon: typeof Star }[] = [
  { id: 'wrong', label: '错题攻坚', route: { name: 'wrong' }, icon: CircleAlert },
  { id: 'starred', label: '收藏与笔记', route: { name: 'starred' }, icon: Star },
  { id: 'io', label: '导入 / 导出', route: { name: 'io' }, icon: ArrowLeftRight },
  { id: 'settings', label: '偏好设置', route: { name: 'settings' }, icon: Settings },
];

function stripMd(md: string, max = 90): string {
  const s = md.replace(/[#>*_`$]/g, '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function HighlightText({ text, kw }: { text: string; kw: string }) {
  if (!kw) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(kw.toLowerCase());
  if (idx < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded bg-primary-soft px-0.5 font-medium text-primary">{text.slice(idx, idx + kw.length)}</mark>
      {text.slice(idx + kw.length)}
    </>
  );
}

export function CommandSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { navigate, prefs } = useUI();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [data, setData] = useState<SearchData | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 100);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!open) {
      setData(null);
      return;
    }
    let alive = true;
    setQuery('');
    setDebouncedQuery('');
    setActiveIdx(0);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 20);
    (async () => {
      const [banks, questions] = await Promise.all([db.banks.toArray(), db.questions.toArray()]);
      if (!alive) return;
      setData({ banks, bankMap: new Map(banks.map((b) => [b.id, b])), questions });
    })();
    return () => {
      alive = false;
      window.clearTimeout(focusTimer);
    };
  }, [open]);

  useModalLayer(open, onClose);

  const kw = debouncedQuery.trim();
  const results = useMemo(() => {
    if (!data) return { banks: [] as Bank[], questions: [] as Question[], routes: kw ? [] : QUICK_ROUTES };
    const lower = kw.toLowerCase();
    if (!lower) {
      return { banks: data.banks.slice(0, 6), questions: [] as Question[], routes: QUICK_ROUTES };
    }
    const banks = data.banks.filter((b) => b.name.toLowerCase().includes(lower) || b.description.toLowerCase().includes(lower)).slice(0, 5);
    const routes = QUICK_ROUTES.filter((r) => r.label.toLowerCase().includes(lower));
    const questions: Question[] = [];
    for (const q of data.questions) {
      if (q.type === 'material') continue;
      const hay = [q.stem, q.analysis, ...q.options.map((o) => o.text), ...q.tags].join(' ').toLowerCase();
      if (hay.includes(lower)) {
        questions.push(q);
        if (questions.length >= 25) break;
      }
    }
    return { banks, questions, routes };
  }, [data, kw]);

  const flatItems = useMemo(() => {
    return [
      ...results.banks.map((b) => ({ kind: 'bank' as const, bank: b })),
      ...results.routes.map((r) => ({ kind: 'route' as const, routeItem: r })),
      ...results.questions.map((q) => ({ kind: 'question' as const, question: q })),
    ];
  }, [results]);

  useEffect(() => {
    setActiveIdx(0);
  }, [kw]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-cmd-idx="${activeIdx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  if (!open) return null;

  const triggerItem = async (item: (typeof flatItems)[number]) => {
    triggerFeedback('tap');
    if (item.kind === 'bank') {
      navigate({ name: 'bank', bankId: item.bank.id });
      onClose();
      return;
    }
    if (item.kind === 'route') {
      navigate(item.routeItem.route);
      onClose();
      return;
    }
    const q = item.question;
    const bankName = data?.bankMap.get(q.bankId)?.name ?? '搜索结果';
    const s = await startListSession(q.bankId, [q.id], `${bankName} · 快捷定位`, prefs.shuffleOptions, 'memorize');
    if (s) navigate({ name: 'session', sessionId: s.id });
    onClose();
  };

  const practiceMatched = async () => {
    if (!results.questions.length) return;
    triggerFeedback('tap');
    const bankId = results.questions[0].bankId;
    const ids = results.questions.filter((q) => q.bankId === bankId).map((q) => q.id);
    const bankName = data?.bankMap.get(bankId)?.name ?? '题库';
    const s = await startListSession(bankId, ids, `${bankName} · 搜索「${kw}」`, prefs.shuffleOptions, 'practice');
    if (s) navigate({ name: 'session', sessionId: s.id });
    onClose();
  };

  const routeStartIdx = results.banks.length;
  const questionStartIdx = results.banks.length + results.routes.length;

  return (
    <div
      className="no-print fixed inset-0 z-[70] flex items-start justify-center bg-black/45 px-3 pt-[6dvh] backdrop-blur-[1.5px] sm:items-center sm:p-6"
      onMouseDown={onClose}
    >
      <div
        className="animate-modal-in flex max-h-[72dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-xl sm:max-h-[76dvh]"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <Search size={18} className="shrink-0 text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(flatItems.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && flatItems[activeIdx]) {
                e.preventDefault();
                triggerItem(flatItems[activeIdx]);
              }
            }}
            placeholder="搜题干、选项、考点、题库或功能…"
            className="flex-1 bg-transparent text-[15px] text-fg placeholder:text-muted focus:outline-none sm:text-sm"
          />
          {query && (
            <IconButton title="清空" className="h-7 w-7" onClick={() => setQuery('')}>
              <X size={14} />
            </IconButton>
          )}
          <span className="hidden sm:inline-flex">
            <Kbd>Esc</Kbd>
          </span>
          <button type="button" onClick={onClose} className="text-xs font-medium text-muted sm:hidden">
            取消
          </button>
        </div>

        <div ref={listRef} className="flex-1 overflow-y-auto p-2">
          {flatItems.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted">
              {kw ? `没有找到包含「${kw}」的结果` : '暂无内容'}
            </div>
          ) : (
            <div className="space-y-0.5">
              {flatItems.map((item, idx) => {
                const active = idx === activeIdx;
                const showBankHeader = idx === 0 && results.banks.length > 0;
                const showRouteHeader = idx === routeStartIdx && results.routes.length > 0;
                const showQuestionHeader = idx === questionStartIdx && results.questions.length > 0;

                return (
                  <div key={item.kind === 'bank' ? `b-${item.bank.id}` : item.kind === 'route' ? `r-${item.routeItem.id}` : `q-${item.question.id}`}>
                    {showBankHeader && (
                      <div className="px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-muted">
                        {kw ? '题库' : '最近题库'}
                      </div>
                    )}
                    {showRouteHeader && (
                      <div className={cx('px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-muted', idx > 0 && 'mt-1.5 border-t border-line/60 pt-2.5')}>
                        快捷跳转
                      </div>
                    )}
                    {showQuestionHeader && (
                      <div className={cx('px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-muted', idx > 0 && 'mt-1.5 border-t border-line/60 pt-2.5')}>
                        题目（{results.questions.length}）
                      </div>
                    )}

                    {item.kind === 'bank' ? (
                      <button
                        type="button"
                        data-cmd-idx={idx}
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => triggerItem(item)}
                        className={cx(
                          'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors',
                          active ? 'bg-surface2 font-medium text-fg' : 'text-fg/90 hover:bg-bg',
                        )}
                      >
                        <Library size={15} className={cx('shrink-0', active ? 'text-primary' : 'text-muted')} />
                        <span className="min-w-0 flex-1 truncate">
                          <HighlightText text={item.bank.name} kw={kw} />
                        </span>
                        <CornerDownLeft size={13} className={cx('hidden shrink-0 text-muted transition sm:block', active ? 'opacity-80' : 'opacity-0')} />
                      </button>
                    ) : item.kind === 'route' ? (
                      (() => {
                        const Icon = item.routeItem.icon;
                        return (
                          <button
                            type="button"
                            data-cmd-idx={idx}
                            onMouseEnter={() => setActiveIdx(idx)}
                            onClick={() => triggerItem(item)}
                            className={cx(
                              'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors',
                              active ? 'bg-surface2 font-medium text-fg' : 'text-fg/90 hover:bg-bg',
                            )}
                          >
                            <Icon size={15} className={cx('shrink-0', active ? 'text-primary' : 'text-muted')} />
                            <span className="min-w-0 flex-1 truncate">
                              <HighlightText text={item.routeItem.label} kw={kw} />
                            </span>
                            <CornerDownLeft size={13} className={cx('hidden shrink-0 text-muted transition sm:block', active ? 'opacity-80' : 'opacity-0')} />
                          </button>
                        );
                      })()
                    ) : (
                      (() => {
                        const q = item.question;
                        const bankName = data?.bankMap.get(q.bankId)?.name;
                        return (
                          <button
                            type="button"
                            data-cmd-idx={idx}
                            onMouseEnter={() => setActiveIdx(idx)}
                            onClick={() => triggerItem(item)}
                            className={cx(
                              'flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left transition-colors',
                              active ? 'bg-surface2' : 'hover:bg-bg',
                            )}
                          >
                            <BookOpen size={15} className={cx('mt-0.5 shrink-0', active ? 'text-primary' : 'text-muted')} />
                            <div className="min-w-0 flex-1">
                              <div className="line-clamp-2 text-sm text-fg">
                                <HighlightText text={stripMd(q.stem, 110)} kw={kw} />
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                                <Badge>{QUESTION_TYPE_LABEL[q.type]}</Badge>
                                {bankName && <span>{bankName}</span>}
                                {q.tags.slice(0, 3).map((t) => (
                                  <span key={t}>#{t}</span>
                                ))}
                              </div>
                            </div>
                          </button>
                        );
                      })()
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {results.questions.length > 0 && (() => {
          const firstBankId = results.questions[0].bankId;
          const firstBankName = data?.bankMap.get(firstBankId)?.name ?? '题库';
          const firstBankCount = results.questions.filter((q) => q.bankId === firstBankId).length;
          const multiBank = firstBankCount < results.questions.length;
          return (
            <div className="flex items-center justify-between gap-2 border-t border-line bg-bg/60 px-4 py-2.5">
              <span className="truncate text-xs text-muted tabular-nums">
                匹配 {results.questions.length} 题{multiBank ? `（跨多库，将练习「${firstBankName}」）` : ''}
              </span>
              <Button size="sm" variant="primary" icon={<Play size={13} />} onClick={practiceMatched}>
                {multiBank ? `刷「${firstBankName}」（${firstBankCount}）` : `刷匹配题目（${firstBankCount}）`}
              </Button>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
