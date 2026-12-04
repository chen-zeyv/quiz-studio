import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Archive,
  CheckCircle2,
  ChevronRight,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileUp,
  Layers,
  Loader2,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type QuestionType } from '../db/types';
import { clearStagedMedia, createBank } from '../db/repo';
import { applyDetachedAnswers, parseQuestionText, type ParsedQuestion } from '../core/textParser';
import { triggerFeedback } from '../core/feedback';
import { importParsed } from '../io/convert';
import { downloadBlob, exportJson, exportMarkdown, exportQBankZip, importQBankZip, mergeData, type MergeReport } from '../io/qbank';
import {
  SUPPORTED_FILE_ACCEPT,
  collectItemWarnings,
  countParsedItems,
  parseUploadedFile,
  reparseEntryText,
  type ParsedFileEntry,
} from '../io/parseFile';
import { SAMPLE_MARKDOWN } from '../data/sample';
import { useUI } from '../store/ui';
import { RichText } from '../components/RichText';
import { Badge, Button, Field, IconButton, Input, Modal, Select, Textarea, Toggle, cx, toast } from '../components/ui';

const MD_HELP = `## 第一章 章节名
1. [单选] 题干
A. 选项一
B. 选项二
答案：B
解析：解析内容
标签：高频
难度：3`;

function previewAnswer(p: ParsedQuestion): string {
  if (p.type === 'single' || p.type === 'multiple') return p.answer.map((i) => String.fromCharCode(65 + Number(i))).join('');
  if (p.type === 'judge') return p.answer[0] === 'true' ? '√' : p.answer[0] === 'false' ? '×' : '';
  if (p.type === 'fill') return p.answer.map((a) => a.split('|').map((s) => s.trim()).filter(Boolean).join(' / ')).join('；');
  if (p.type === 'subjective') return (p.answer[0] ?? '').slice(0, 60);
  return '';
}

function flatCount(items: ParsedQuestion[]): Record<string, number> {
  const c: Record<string, number> = {};
  const walk = (list: ParsedQuestion[]) =>
    list.forEach((p) => {
      c[p.type] = (c[p.type] ?? 0) + 1;
      walk(p.children);
    });
  walk(items);
  return c;
}

function countWithAnalysis(items: ParsedQuestion[]): number {
  let n = 0;
  const walk = (list: ParsedQuestion[]) =>
    list.forEach((p) => {
      if (p.type !== 'material' && p.analysis.trim() !== '') n++;
      walk(p.children);
    });
  walk(items);
  return n;
}

function plainSnippet(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? flat.slice(0, limit) + '…' : flat;
}

function formatBadgeColor(fmt: string): 'primary' | 'ok' | 'warn' | 'bad' | 'default' {
  if (fmt === 'docx') return 'primary';
  if (fmt === 'pdf') return 'bad';
  if (['xlsx', 'xls', 'csv', 'ods'].includes(fmt)) return 'ok';
  if (fmt === 'qbank.zip' || fmt === 'zip') return 'warn';
  return 'default';
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function IOPage({ bankId: initialBankId }: { bankId?: string }) {
  const { navigate, setPrefs, prefs, consumeImportFiles } = useUI();
  const banks = useLiveQuery(() => db.banks.toArray(), []) ?? [];

  // 一级主视图：导入 / 导出分离，保持极度清爽
  const [section, setSection] = useState<'import' | 'export'>('import');

  // ── 目标题库 ──
  const [target, setTarget] = useState<string>(initialBankId ?? '');
  const [newName, setNewName] = useState('');
  const [mode, setMode] = useState<'files' | 'text'>('files');
  const [optionsOpen, setOptionsOpen] = useState(false);

  // ── 多文件批量导入 ──
  const [entries, setEntries] = useState<ParsedFileEntry[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<'preview' | 'raw'>('preview');
  const [chapterPerFile, setChapterPerFile] = useState(true);
  const [paperPerFile, setPaperPerFile] = useState(false);
  const [dedupe, setDedupe] = useState(true);
  const [autoTag, setAutoTag] = useState(true);
  const [parsingLabel, setParsingLabel] = useState<string | null>(null);

  // ── 文本粘贴导入 ──
  const [text, setText] = useState('');
  const [detachedAns, setDetachedAns] = useState('');
  const [showDetached, setShowDetached] = useState(false);
  const [dropFirst, setDropFirst] = useState(false);

  const [busy, setBusy] = useState(false);
  const [mergeReport, setMergeReport] = useState<MergeReport | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const entriesRef = useRef<ParsedFileEntry[]>(entries);
  entriesRef.current = entries;

  // 离开导入页时自动清理未确认导入的预览暂存图片，避免内存驻留
  useEffect(() => {
    return () => {
      const hashes = entriesRef.current.flatMap((e) => e.stagedMediaHashes ?? []);
      if (hashes.length) clearStagedMedia(hashes);
    };
  }, []);

  useEffect(() => {
    if (target === '__new__') return;
    if (target && banks.length > 0 && !banks.some((b) => b.id === target)) {
      setTarget(banks[0].id);
    } else if (!target && banks.length && !initialBankId) {
      setTarget(banks[0].id);
    }
  }, [banks, target, initialBankId]);

  const activeEntry = useMemo(() => entries.find((e) => e.id === activeId) ?? entries[0] ?? null, [entries, activeId]);

  const textParsed = useMemo(() => {
    if (!text.trim()) return { items: [], warnings: [], matched: 0 };
    const base = parseQuestionText(text);
    if (detachedAns.trim()) return applyDetachedAnswers(base.items, detachedAns);
    return { ...base, matched: 0 };
  }, [text, detachedAns]);

  useEffect(() => {
    if (mode !== 'text') return;
    const firstLevels = new Set(textParsed.items.map((i) => i.chapterPath[0]).filter(Boolean));
    const hasH1 = /^#\s/m.test(text);
    setDropFirst(hasH1 && firstLevels.size === 1);
  }, [text, textParsed.items, mode]);

  useEffect(() => {
    const queued = consumeImportFiles();
    if (queued.length) handleFiles(queued);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFiles = async (fileList: FileList | File[]) => {
    const list = Array.from(fileList);
    if (!list.length) return;
    setMergeReport(null);
    setMode('files');
    setBusy(true);
    try {
      const parsedList: ParsedFileEntry[] = [];
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        setParsingLabel(`解析中 (${i + 1}/${list.length})：${f.name}`);
        parsedList.push(await parseUploadedFile(f));
      }
      setEntries((prev) => [...prev, ...parsedList]);
      setActiveId((cur) => cur ?? parsedList[0]?.id ?? null);
      const errCount = parsedList.filter((p) => p.error).length;
      if (errCount) toast(`已解析 ${parsedList.length} 个文件，${errCount} 个失败`, 'bad');
      else toast(`已解析 ${parsedList.length} 个文件`, 'ok');
    } finally {
      setParsingLabel(null);
      setBusy(false);
    }
  };

  const selectedEntries = entries.filter((e) => e.selected && !e.error);
  const selectedQuestionCount = selectedEntries.reduce((sum, e) => sum + (e.kind === 'questions' ? countParsedItems(e.items) : 0), 0);
  const selectedQbankCount = selectedEntries.filter((e) => e.kind === 'qbank').length;

  const doImportFiles = async () => {
    if (!selectedEntries.length) return;
    setBusy(true);
    try {
      let bankId = target;
      const questionEntries = selectedEntries.filter((e) => e.kind === 'questions');
      const qbankEntries = selectedEntries.filter((e) => e.kind === 'qbank');

      let combinedMerge: MergeReport | null = null;
      for (const qbe of qbankEntries) {
        const r = qbe.qbankFile ? await importQBankZip(qbe.qbankFile) : qbe.qbankData ? await mergeData(qbe.qbankData) : null;
        if (r) {
          combinedMerge = combinedMerge
            ? {
                banks: combinedMerge.banks + r.banks,
                questionsAdded: combinedMerge.questionsAdded + r.questionsAdded,
                questionsUpdated: combinedMerge.questionsUpdated + r.questionsUpdated,
                attemptsAdded: combinedMerge.attemptsAdded + r.attemptsAdded,
                mediaAdded: combinedMerge.mediaAdded + r.mediaAdded,
              }
            : r;
        }
      }
      if (combinedMerge) setMergeReport(combinedMerge);

      let totalAdded = 0;
      let totalSkipped = 0;
      if (questionEntries.length > 0) {
        if (bankId === '__new__' || !bankId) {
          const fallbackName = questionEntries.length === 1 ? questionEntries[0].baseName : `${questionEntries[0].baseName} 等 ${questionEntries.length} 个文件`;
          const created = await createBank(newName.trim() || fallbackName);
          bankId = created.id;
        }
        for (const entry of questionEntries) {
          if (!entry.items.length) continue;
          const r = await importParsed(bankId, entry.items, {
            rootChapterName: chapterPerFile ? entry.baseName : undefined,
            dedupe,
            autoTagFromAnalysis: autoTag,
            sourceFile: { name: entry.fileName, format: entry.format, size: entry.size },
            createPaper: paperPerFile ? { name: entry.baseName } : undefined,
          });
          totalAdded += r.added;
          totalSkipped += r.skipped;
        }
      }

      const importedIds = new Set(selectedEntries.map((e) => e.id));
      const importedHashes = selectedEntries.flatMap((e) => e.stagedMediaHashes ?? []);
      if (importedHashes.length) clearStagedMedia(importedHashes);
      setEntries((prev) => prev.filter((e) => !importedIds.has(e.id)));
      setActiveId(null);

      if (questionEntries.length > 0) {
        triggerFeedback('ok');
        toast(`已导入 ${totalAdded} 题${totalSkipped ? `（跳过重复 ${totalSkipped}）` : ''}`, 'ok');
        navigate({ name: 'bank', bankId });
      } else if (combinedMerge) {
        triggerFeedback('ok');
        toast('迁移包已合并', 'ok');
      }
    } catch (e) {
      triggerFeedback('bad');
      toast('导入失败：' + (e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const doImportText = async () => {
    if (!textParsed.items.length) return;
    setBusy(true);
    try {
      let bankId = target;
      if (bankId === '__new__' || !bankId) {
        bankId = (await createBank(newName.trim() || '新题库')).id;
      }
      const r = await importParsed(bankId, textParsed.items, {
        dropFirstHeading: dropFirst,
        dedupe,
        autoTagFromAnalysis: autoTag,
        sourceFile: { name: `粘贴文本-${new Date().toLocaleDateString()}`, format: 'md', size: new Blob([text]).size },
      });
      triggerFeedback('ok');
      toast(`已导入 ${r.added} 题${r.skipped ? `（跳过重复 ${r.skipped}）` : ''}`, 'ok');
      setText('');
      setDetachedAns('');
      navigate({ name: 'bank', bankId });
    } catch (e) {
      triggerFeedback('bad');
      toast('导入失败：' + (e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  // ── 导出 ──
  const [exportIds, setExportIds] = useState<Set<string>>(new Set(initialBankId ? [initialBankId] : []));
  const [withProgress, setWithProgress] = useState(true);
  useEffect(() => {
    if (!initialBankId && banks.length && exportIds.size === 0) setExportIds(new Set(banks.map((b) => b.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [banks.length]);
  const validExportIds = useMemo(() => banks.filter((b) => exportIds.has(b.id)).map((b) => b.id), [banks, exportIds]);

  const doExport = async (fmt: 'zip' | 'json' | 'xlsx' | 'md') => {
    const ids = validExportIds;
    if (!ids.length) {
      triggerFeedback('bad');
      return toast('请选择要导出的题库', 'bad');
    }
    setBusy(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const label = ids.length === 1 ? (banks.find((b) => b.id === ids[0])?.name ?? '题库') : `${ids.length}个题库`;
      const safe = label.replace(/[\\/:*?"<>|]/g, '_');
      let msg = '导出完成';
      if (fmt === 'zip') msg = await downloadBlob(await exportQBankZip(ids, withProgress), `${safe}-${stamp}.qbank.zip`);
      else if (fmt === 'json') msg = await downloadBlob(await exportJson(ids, withProgress), `${safe}-${stamp}.json`);
      else if (fmt === 'xlsx') {
        const { exportExcel } = await import('../io/spreadsheet');
        msg = await exportExcel(ids, `${safe}-${stamp}.xlsx`);
      } else msg = await downloadBlob(await exportMarkdown(ids), `${safe}-${stamp}.md`);
      if (fmt === 'zip' && withProgress && ids.length === banks.length && msg !== '已取消导出') setPrefs({ lastBackupAt: Date.now() });
      triggerFeedback('ok');
      toast(msg, 'ok');
    } catch (e) {
      triggerFeedback('bad');
      toast('导出失败：' + (e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const textCounts = flatCount(textParsed.items);
  const textTotalCount = Object.values(textCounts).reduce((a, b) => a + b, 0);
  const activeWarnings = activeEntry ? [...activeEntry.docWarnings, ...collectItemWarnings(activeEntry.items)] : [];

  const exportFormats: { id: 'zip' | 'xlsx' | 'md' | 'json'; title: string; sub: string; icon: typeof Archive }[] = [
    { id: 'zip', title: '完整备份 (.qbank.zip)', sub: '含图片与学习进度，跨设备迁移', icon: Archive },
    { id: 'xlsx', title: 'Excel 表格 (.xlsx)', sub: '便于编辑与整理', icon: FileSpreadsheet },
    { id: 'md', title: 'Markdown 文本 (.md)', sub: '纯文本阅读与存档', icon: FileCode2 },
    { id: 'json', title: 'JSON 数据 (.json)', sub: '不含图片', icon: FileJson },
  ];

  return (
    <div className="mx-auto max-w-4xl overflow-x-hidden px-4 py-5 sm:px-8 sm:py-8">
      {/* 顶栏：标题 + 一级分段切换（导入 / 导出） */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold sm:text-2xl">数据</h1>
        <div className="flex gap-1 rounded-full bg-surface2 p-1 text-sm">
          {(
            [
              ['import', '导入', Upload],
              ['export', '导出', Download],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                triggerFeedback('tap');
                setSection(k);
              }}
              className={cx(
                'flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-medium transition-colors',
                section === k ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg',
              )}
            >
              <Icon size={14} /> {label}
            </button>
          ))}
        </div>
      </div>

      {section === 'import' ? (
        <div className="space-y-5">
          {/* 顶部目标与二级设置入口 */}
          <div className="flex flex-wrap items-end gap-3">
            <Field label="目标题库" className="min-w-[160px] flex-1">
              <Select value={target} onChange={(e) => setTarget(e.target.value)}>
                {banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
                <option value="__new__">＋ 新建题库…</option>
              </Select>
            </Field>
            {(target === '__new__' || !banks.length) && (
              <Field label="新题库名称" className="min-w-[160px] flex-1">
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="留空按文件名命名" />
              </Field>
            )}
            <Button size="sm" variant="secondary" className="h-10.5 sm:h-9" icon={<SlidersHorizontal size={14} />} onClick={() => setOptionsOpen(true)}>
              选项与模板
            </Button>
          </div>

          {/* 方式切换 */}
          <div className="flex gap-4 border-b border-line text-sm">
            {(
              [
                ['files', '文件导入', Layers],
                ['text', '文本粘贴', FileText],
              ] as const
            ).map(([k, label, Icon]) => (
              <button
                key={k}
                type="button"
                onClick={() => setMode(k)}
                className={cx(
                  'flex items-center gap-1.5 border-b-2 pb-2.5 transition-colors',
                  mode === k ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted hover:text-fg',
                )}
              >
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>

          {mode === 'files' ? (
            <div className="space-y-4">
              {/* 极简上传区：去掉格式枚举提示 */}
              <div
                className="flex cursor-pointer flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-primary/35 bg-surface px-5 py-9 text-center transition-colors hover:border-primary hover:bg-primary-soft/20"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
                }}
              >
                {parsingLabel ? (
                  <>
                    <Loader2 size={26} className="animate-spin text-primary" />
                    <div className="text-sm font-medium">{parsingLabel}</div>
                  </>
                ) : (
                  <>
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-soft text-primary">
                      <FileUp size={22} />
                    </div>
                    <div className="text-sm font-semibold text-fg">{entries.length ? '继续添加文件' : '选择或拖入文件'}</div>
                  </>
                )}
              </div>

              {entries.length > 0 && (
                <>
                  <div className="divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
                    <div className="flex items-center justify-between bg-bg/60 px-4 py-2 text-xs text-muted">
                      <span>已选 {selectedEntries.length}/{entries.length} 个文件 · {selectedQuestionCount} 题</span>
                      <button
                        type="button"
                        onClick={() => {
                          const hashes = entries.flatMap((x) => x.stagedMediaHashes ?? []);
                          if (hashes.length) clearStagedMedia(hashes);
                          setEntries([]);
                          setActiveId(null);
                        }}
                        className="hover:text-fg"
                      >
                        清空
                      </button>
                    </div>
                    {entries.map((e) => {
                      const qCount = e.kind === 'questions' ? countParsedItems(e.items) : 0;
                      const wCount = e.docWarnings.length + collectItemWarnings(e.items).length;
                      const isActive = activeEntry?.id === e.id;
                      return (
                        <div
                          key={e.id}
                          onClick={() => {
                            setActiveId(e.id);
                            setPreviewTab('preview');
                          }}
                          className={cx(
                            'flex cursor-pointer items-center gap-3 px-4 py-3 text-sm transition-colors',
                            isActive ? 'bg-primary-soft/35' : 'hover:bg-bg/50',
                          )}
                        >
                          <input
                            type="checkbox"
                            disabled={!!e.error}
                            checked={e.selected}
                            onClick={(ev) => ev.stopPropagation()}
                            onChange={() =>
                              setEntries((prev) => prev.map((x) => (x.id === e.id ? { ...x, selected: !x.selected } : x)))
                            }
                            className="accent-[var(--primary)]"
                          />
                          <Badge tone={formatBadgeColor(e.format)} className="shrink-0 uppercase">
                            {e.format}
                          </Badge>
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{e.fileName}</div>
                            <div className="text-xs text-muted">
                              {e.error ? (
                                <span className="text-bad">{e.error}</span>
                              ) : e.kind === 'qbank' ? (
                                e.metaHint
                              ) : (
                                <>
                                  {fmtSize(e.size)} · {qCount} 题{wCount > 0 && <span className="ml-2 text-warn">{wCount} 条提醒</span>}
                                </>
                              )}
                            </div>
                          </div>
                          <IconButton
                            title="移除"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              if (e.stagedMediaHashes?.length) clearStagedMedia(e.stagedMediaHashes);
                              setEntries((prev) => prev.filter((x) => x.id !== e.id));
                              if (activeId === e.id) setActiveId(null);
                            }}
                          >
                            <Trash2 size={14} />
                          </IconButton>
                        </div>
                      );
                    })}
                  </div>

                  {activeEntry && activeEntry.kind === 'questions' && !activeEntry.error && (
                    <div className="min-w-0 space-y-3 overflow-hidden rounded-2xl bg-surface p-4 ring-1 ring-line/70">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 truncate text-sm font-semibold">
                          {activeEntry.fileName}（{countParsedItems(activeEntry.items)} 题）
                        </div>
                        {activeEntry.rawText !== undefined && (
                          <div className="flex gap-1 rounded-theme bg-surface2 p-0.5 text-xs">
                            <button
                              type="button"
                              onClick={() => setPreviewTab('preview')}
                              className={cx('rounded px-2.5 py-1', previewTab === 'preview' ? 'bg-surface font-medium shadow-2xs' : 'text-muted')}
                            >
                              预览
                            </button>
                            <button
                              type="button"
                              onClick={() => setPreviewTab('raw')}
                              className={cx('rounded px-2.5 py-1', previewTab === 'raw' ? 'bg-surface font-medium shadow-2xs' : 'text-muted')}
                            >
                              微调文本
                            </button>
                          </div>
                        )}
                      </div>

                      {activeWarnings.length > 0 && (
                        <div className="max-h-28 overflow-y-auto rounded-xl bg-warn-soft/80 px-3 py-2 text-xs text-warn">
                          {activeWarnings.slice(0, 15).map((w, i) => (
                            <div key={i}>• {w}</div>
                          ))}
                        </div>
                      )}

                      {previewTab === 'raw' && activeEntry.rawText !== undefined ? (
                        <div className="space-y-3">
                          <Textarea
                            rows={10}
                            className="font-mono text-xs"
                            value={activeEntry.rawText}
                            onChange={(ev) => {
                              const val = ev.target.value;
                              setEntries((prev) => prev.map((x) => (x.id === activeEntry.id ? reparseEntryText(x, val) : x)));
                            }}
                          />
                          <Field label="独立答案区（可选）">
                            <Textarea
                              rows={4}
                              className="font-mono text-xs"
                              placeholder="1-5 ABCDA"
                              value={activeEntry.detachedAnswerText ?? ''}
                              onChange={(ev) => {
                                const ans = ev.target.value;
                                setEntries((prev) =>
                                  prev.map((x) => (x.id === activeEntry.id ? reparseEntryText(x, x.rawText ?? '', ans) : x)),
                                );
                              }}
                            />
                          </Field>
                        </div>
                      ) : (
                        <PreviewList items={activeEntry.items} />
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-xs text-muted">
                      {selectedQuestionCount ? `${selectedQuestionCount} 题` : ''}
                      {selectedQbankCount ? `${selectedQuestionCount ? ' · ' : ''}${selectedQbankCount} 备份包` : ''}
                    </span>
                    <Button variant="primary" icon={<CheckCircle2 size={16} />} onClick={doImportFiles} disabled={!selectedEntries.length || busy}>
                      开始导入
                    </Button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-2.5">
                  <Textarea
                    rows={14}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    className="font-mono text-[13px]"
                    placeholder="粘贴题目文本…"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setText(SAMPLE_MARKDOWN)}>
                      填入示例
                    </Button>
                    <Button size="sm" variant={showDetached ? 'soft' : 'ghost'} onClick={() => setShowDetached((v) => !v)}>
                      {showDetached ? '收起答案区' : '＋ 独立答案区'}
                    </Button>
                  </div>
                  {showDetached && (
                    <Textarea
                      rows={4}
                      className="font-mono text-xs"
                      value={detachedAns}
                      onChange={(e) => setDetachedAns(e.target.value)}
                      placeholder="粘贴独立答案（如 1-5 ABCDA）"
                    />
                  )}
                </div>
                <div className="min-w-0 space-y-2.5">
                  {textParsed.warnings.length > 0 && (
                    <div className="max-h-24 overflow-y-auto rounded-xl bg-warn-soft/80 px-3 py-2 text-xs text-warn">
                      {textParsed.warnings.slice(0, 12).map((w, i) => (
                        <div key={i}>• {w}</div>
                      ))}
                    </div>
                  )}
                  <PreviewList items={textParsed.items} />
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-line/70 pt-3">
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {(Object.keys(textCounts) as QuestionType[]).map((t) => (
                    <Badge key={t} tone="primary">
                      {QUESTION_TYPE_LABEL[t]} {textCounts[t]}
                    </Badge>
                  ))}
                </div>
                <Button variant="primary" onClick={doImportText} disabled={!textParsed.items.length || busy}>
                  导入 {textTotalCount} 题
                </Button>
              </div>
            </div>
          )}

          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept={SUPPORTED_FILE_ACCEPT}
            onChange={(e) => {
              if (e.target.files?.length) handleFiles(e.target.files);
              e.target.value = '';
            }}
          />

          {mergeReport && (
            <div className="rounded-xl bg-ok-soft px-4 py-3 text-sm text-ok">
              已合并 {mergeReport.banks} 个题库 · 新增 {mergeReport.questionsAdded} 题 · 作答 {mergeReport.attemptsAdded} 条
            </div>
          )}
        </div>
      ) : (
        /* 导出独立视图：题库多选列表 + 差异化格式选择行 */
        <div className="space-y-5">
          <div className="overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
            <div className="flex items-center justify-between border-b border-line/60 px-4 py-2.5 text-xs text-muted">
              <span>选择导出题库（{validExportIds.length}/{banks.length}）</span>
              {banks.length > 1 && (
                <button
                  type="button"
                  onClick={() => setExportIds(validExportIds.length === banks.length ? new Set() : new Set(banks.map((b) => b.id)))}
                  className="text-primary hover:underline"
                >
                  {validExportIds.length === banks.length ? '全不选' : '全选'}
                </button>
              )}
            </div>
            <div className="max-h-52 divide-y divide-line/50 overflow-y-auto">
              {banks.length === 0 && <div className="px-4 py-6 text-center text-sm text-muted">暂无题库</div>}
              {banks.map((b) => (
                <label key={b.id} className="flex cursor-pointer items-center gap-3 px-4 py-3 text-sm transition-colors hover:bg-bg/60">
                  <input
                    type="checkbox"
                    className="accent-[var(--primary)]"
                    checked={exportIds.has(b.id)}
                    onChange={() =>
                      setExportIds((s) => {
                        const n = new Set(s);
                        if (n.has(b.id)) n.delete(b.id);
                        else n.add(b.id);
                        return n;
                      })
                    }
                  />
                  <span className="truncate font-medium">{b.name}</span>
                </label>
              ))}
            </div>
            <div className="border-t border-line/60 px-4 py-1">
              <Toggle checked={withProgress} onChange={setWithProgress} label="包含学习进度与错题记录" />
            </div>
          </div>

          <div className="divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
            {exportFormats.map((f) => {
              const Icon = f.icon;
              return (
                <button
                  key={f.id}
                  type="button"
                  disabled={busy || !validExportIds.length}
                  onClick={() => doExport(f.id)}
                  className="group flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-bg/60 active:bg-surface2/60 disabled:opacity-40"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface2 text-muted transition-colors group-hover:bg-primary-soft group-hover:text-primary">
                    {busy ? <Loader2 size={17} className="animate-spin" /> : <Icon size={17} />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-fg">{f.title}</div>
                    <div className="text-xs text-muted">{f.sub}</div>
                  </div>
                  <ChevronRight size={16} className="shrink-0 text-muted/70" />
                </button>
              );
            })}
          </div>

          <div className="text-xs text-muted">
            上次完整备份：{prefs.lastBackupAt ? new Date(prefs.lastBackupAt).toLocaleString() : '从未'}
          </div>
        </div>
      )}

      {/* 二级弹窗：导入选项与模板下载 */}
      <Modal open={optionsOpen} onClose={() => setOptionsOpen(false)} title="导入选项与模板" width={460}>
        <div className="space-y-4">
          <div className="divide-y divide-line/60 rounded-xl bg-bg/60 px-3.5 py-1">
            <Toggle checked={dedupe} onChange={setDedupe} label="自动跳过重复题" />
            <Toggle checked={autoTag} onChange={setAutoTag} label="提取解析【考点】为标签" />
            <Toggle checked={chapterPerFile} onChange={setChapterPerFile} label="按文件名建章节" />
            <Toggle checked={paperPerFile} onChange={setPaperPerFile} label="为每个文件生成套卷" />
            <Toggle checked={dropFirst} onChange={setDropFirst} label="文本一级标题不建章节" />
          </div>

          <div className="divide-y divide-line/60 overflow-hidden rounded-xl border border-line/70 bg-surface">
            <button
              type="button"
              onClick={async () => {
                try {
                  const { downloadTemplate } = await import('../io/spreadsheet');
                  const msg = await downloadTemplate();
                  triggerFeedback('ok');
                  toast(msg, 'ok');
                } catch (e) {
                  triggerFeedback('bad');
                  toast('导出失败：' + (e as Error).message, 'bad');
                }
              }}
              className="flex w-full items-center justify-between px-3.5 py-3 text-left text-sm hover:bg-bg/60"
            >
              <span className="flex items-center gap-2 font-medium">
                <FileSpreadsheet size={15} className="text-ok" /> 下载 Excel 模板
              </span>
              <Download size={14} className="text-muted" />
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  const msg = await downloadBlob(new Blob([MD_HELP], { type: 'text/markdown' }), 'Markdown题库模板.md');
                  triggerFeedback('ok');
                  toast(msg, 'ok');
                } catch (e) {
                  triggerFeedback('bad');
                  toast('导出失败：' + (e as Error).message, 'bad');
                }
              }}
              className="flex w-full items-center justify-between px-3.5 py-3 text-left text-sm hover:bg-bg/60"
            >
              <span className="flex items-center gap-2 font-medium">
                <FileCode2 size={15} className="text-primary" /> 下载 Markdown 模板
              </span>
              <Download size={14} className="text-muted" />
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function PreviewList({ items }: { items: ParsedQuestion[] }) {
  const LIMIT = 60;
  if (!items.length) {
    return (
      <div className="flex min-h-40 items-center justify-center rounded-xl border border-dashed border-line text-sm text-muted">
        暂无预览
      </div>
    );
  }
  const answerable = countParsedItems(items);
  const withAnalysis = countWithAnalysis(items);
  let n = 0;
  const render = (p: ParsedQuestion, child = false): React.ReactNode => {
    n++;
    if (n > LIMIT) return null;
    return (
      <div key={`${p.line}-${n}`} className={cx('min-w-0 overflow-hidden rounded-xl border px-3 py-2 text-sm', p.warnings.length ? 'border-warn/60' : 'border-line', child && 'ml-4')}>
        <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <Badge tone={p.type === 'material' ? 'warn' : 'primary'}>{QUESTION_TYPE_LABEL[p.type]}</Badge>
          {p.num !== undefined && <span>#{p.num}</span>}
          {p.chapterPath.length > 0 && <span className="truncate">{p.chapterPath.join(' / ')}</span>}
        </div>
        <div className="max-h-28 overflow-hidden break-words">
          <RichText text={p.stem} className="text-sm" />
        </div>
        {p.options.length > 0 && (
          <div className="mt-1 grid min-w-0 gap-x-4 text-xs text-muted sm:grid-cols-2">
            {p.options.map((o, i) => (
              <div key={i} className={cx('min-w-0 truncate', p.answer.includes(String(i)) && 'font-semibold text-ok')}>
                {String.fromCharCode(65 + i)}. {o}
              </div>
            ))}
          </div>
        )}
        {p.type !== 'material' && (
          <div className="mt-1 text-xs">
            <span className="text-muted">答案：</span>
            <span className="text-ok">{previewAnswer(p) || <span className="text-bad">未识别</span>}</span>
          </div>
        )}
        {p.analysis.trim() !== '' && (
          <div className="mt-1 line-clamp-2 text-xs text-muted">
            <span className="font-medium text-primary">解析：</span>
            {plainSnippet(p.analysis, 120)}
          </div>
        )}
        {p.children.map((c) => render(c, true))}
      </div>
    );
  };
  return (
    <div className="max-h-[440px] space-y-2 overflow-y-auto pr-1">
      <div className="sticky top-0 z-10 rounded-theme bg-surface/95 px-1 py-1 text-xs text-muted backdrop-blur">
        {answerable} 题 · 含解析 {withAnalysis} 题
      </div>
      {items.map((p) => render(p))}
      {n > LIMIT && <div className="py-2 text-center text-xs text-muted">仅预览前 {LIMIT} 题</div>}
    </div>
  );
}
