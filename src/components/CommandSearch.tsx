import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, CornerDownLeft, Library, Play, Search, X } from 'lucide-react';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type Bank, type Question } from '../db/types';
import { startListSession } from '../db/sessionService';
import { useUI } from '../store/ui';
import { Badge, Button, IconButton, Kbd, cx } from './ui';

interface SearchData {
  banks: Bank[];
  bankMap: Map<string, Bank>;
  questions: Question[];
}

function stripMd(md: string, max = 90): string {
  const s = md.replace(/[#>*_`$]/g, '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

export function CommandSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { navigate, prefs } = useUI();
  const [query, setQuery] = useState('');
  const [data, setData] = useState<SearchData | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    setTimeout(() => inputRef.current?.focus(), 20);
    (async () => {
      const [banks, questions] = await Promise.all([db.banks.toArray(), db.questions.toArray()]);
      setData({ banks, bankMap: new Map(banks.map((b) => [b.id, b])), questions });
    })();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  const results = useMemo(() => {
    if (!data) return { banks: [] as Bank[], questions: [] as Question[] };
    const kw = query.trim().toLowerCase();
    if (!kw) {
      return { banks: data.banks.slice(0, 6), questions: [] as Question[] };
    }
    const banks = data.banks.filter((b) => b.name.toLowerCase().includes(kw) || b.description.toLowerCase().includes(kw)).slice(0, 5);
    const questions: Question[] = [];
    for (const q of data.questions) {
      if (q.type === 'material') continue;
      const hay = [q.stem, q.analysis, ...q.options.map((o) => o.text), ...q.tags].join(' ').toLowerCase();
      if (hay.includes(kw)) {
        questions.push(q);
        if (questions.length >= 25) break;
      }
    }
    return { banks, questions };
  }, [data, query]);

  const flatItems = useMemo(() => {
    return [
      ...results.banks.map((b) => ({ kind: 'bank' as const, bank: b })),
      ...results.questions.map((q) => ({ kind: 'question' as const, question: q })),
    ];
  }, [results]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const triggerItem = async (item: (typeof flatItems)[number]) => {
    if (item.kind === 'bank') {
      navigate({ name: 'bank', bankId: item.bank.id });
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
    const bankId = results.questions[0].bankId;
    const ids = results.questions.filter((q) => q.bankId === bankId).map((q) => q.id);
    const bankName = data?.bankMap.get(bankId)?.name ?? '题库';
    const s = await startListSession(bankId, ids, `${bankName} · 搜索「${query.trim()}」`, prefs.shuffleOptions, 'practice');
    if (s) navigate({ name: 'session', sessionId: s.id });
    onClose();
  };

  return (
    <div
      className="no-print fixed inset-0 z-[70] flex items-start justify-center bg-black/45 p-3 pt-[8vh] backdrop-blur-[1.5px] sm:p-4 sm:pt-[10vh]"
      onMouseDown={onClose}
    >
      <div
        className="animate-modal-in flex max-h-[78vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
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
            placeholder="跨全库搜索题目、选项、考点、口诀或题库名…"
            className="flex-1 bg-transparent text-sm text-fg placeholder:text-muted focus:outline-none"
          />
          {query && (
            <IconButton title="清空" className="h-7 w-7" onClick={() => setQuery('')}>
              <X size={14} />
            </IconButton>
          )}
          <Kbd>Esc</Kbd>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {flatItems.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted">
              {query.trim() ? `没有找到包含「${query.trim()}」的题库或题目` : '暂无题库'}
            </div>
          ) : (
            <div className="space-y-0.5">
              {results.banks.length > 0 && (
                <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  {query.trim() ? '匹配题库' : '快捷进入题库'}
                </div>
              )}
              {flatItems.map((item, idx) => {
                const active = idx === activeIdx;
                if (item.kind === 'bank') {
                  return (
                    <button
                      key={`b-${item.bank.id}`}
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => triggerItem(item)}
                      className={cx(
                        'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition',
                        active ? 'bg-primary-soft text-primary' : 'hover:bg-bg',
                      )}
                    >
                      <Library size={16} className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate font-medium">{item.bank.name}</span>
                      <CornerDownLeft size={14} className={cx('shrink-0 opacity-0 transition', active && 'opacity-70')} />
                    </button>
                  );
                }
                const q = item.question;
                const bankName = data?.bankMap.get(q.bankId)?.name;
                return (
                  <button
                    key={`q-${q.id}`}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => triggerItem(item)}
                    className={cx(
                      'flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition',
                      active ? 'bg-primary-soft/80' : 'hover:bg-bg',
                    )}
                  >
                    <BookOpen size={15} className="mt-0.5 shrink-0 text-primary" />
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-1 text-sm text-fg">{stripMd(q.stem, 110)}</div>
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
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line bg-bg/60 px-4 py-2 text-xs text-muted">
          <span className="hidden sm:inline">↑↓ 选择 · Enter 打开查看 · 支持搜题干/考点/口诀</span>
          <span className="sm:hidden">点选条目即可直达</span>
          {results.questions.length > 0 && (
            <Button size="sm" variant="primary" icon={<Play size={13} />} onClick={practiceMatched}>
              刷匹配题目（{results.questions.filter((q) => q.bankId === results.questions[0].bankId).length}）
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
