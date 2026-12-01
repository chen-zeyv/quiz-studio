import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Archive,
  CheckCircle2,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileUp,
  Layers,
  Loader2,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { db } from '../db/schema';
import { QUESTION_TYPE_LABEL, type QuestionType } from '../db/types';
import { createBank } from '../db/repo';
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
import { Badge, Button, Card, Field, IconButton, Input, Select, Textarea, Toggle, cx, toast } from '../components/ui';

const MD_HELP = `## 第一章 章节名（# 的层级 = 章节层级）
1. [单选] 题干，支持 **Markdown**、$公式$、图片
A. 选项一
B. 选项二
答案：B
解析：可多行
标签：高频, 2024真题
难度：3

2. 多选题可省略类型标记（答案多个字母自动识别）
A、甲  B、乙  C、丙
答案：AC

3. 判断题：答案写 对/错、√/×
答案：√

4. 填空题用 ____ 表示空位，____ 为第二空
答案：第一空|等价答案；第二空

5. [简答] 没有选项的题按简答题处理
答案：参考答案

6. [材料] 材料题的共用材料……
(1) 子题一……
A. …  B. …
答案：A
(2) 子题二……
答案：对`;

function previewAnswer(p: ParsedQuestion): string {
  if (p.type === 'single' || p.type === 'multiple') return p.answer.map((i) => String.fromCharCode(65 + Number(i))).join('');
  if (p.type === 'judge') return p.answer[0] === 'true' ? '√' : p.answer[0] === 'false' ? '×' : '';
  if (p.type === 'fill') return p.answer.join('；');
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

/** 含解析的题目数（与“识别 N 题”口径一致：材料题父题不计入，遍历子题） */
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

/** 预览用纯文本：压平换行与多余空白，超长截断 */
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
  const { navigate, setPrefs, prefs } = useUI();
  const banks = useLiveQuery(() => db.banks.toArray(), []) ?? [];

  // ── 目标题库 ──
  const [target, setTarget] = useState<string>(initialBankId ?? '');
  const [newName, setNewName] = useState('');
  const [mode, setMode] = useState<'files' | 'text'>('files');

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

  useEffect(() => {
    if (!target && banks.length && !initialBankId) setTarget(banks[0].id);
  }, [banks, target, initialBankId]);

  const activeEntry = useMemo(() => entries.find((e) => e.id === activeId) ?? entries[0] ?? null, [entries, activeId]);

  const textParsed = useMemo(() => {
    if (!text.trim()) return { items: [], warnings: [], matched: 0 };
    const base = parseQuestionText(text);
    if (detachedAns.trim()) return applyDetachedAnswers(base.items, detachedAns);
    return { ...base, matched: 0 };
  }, [text, detachedAns]);

  // 一级标题看起来像试卷名时默认去掉
  useEffect(() => {
    if (mode !== 'text') return;
    const firstLevels = new Set(textParsed.items.map((i) => i.chapterPath[0]).filter(Boolean));
    const hasH1 = /^#\s/m.test(text);
    setDropFirst(hasH1 && firstLevels.size === 1);
  }, [text, textParsed.items, mode]);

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
        setParsingLabel(`正在解析 (${i + 1}/${list.length})：${f.name}`);
        parsedList.push(await parseUploadedFile(f));
      }
      setEntries((prev) => [...prev, ...parsedList]);
      setActiveId((cur) => cur ?? parsedList[0]?.id ?? null);
      const errCount = parsedList.filter((p) => p.error).length;
      if (errCount) toast(`已解析 ${parsedList.length} 个文件，其中 ${errCount} 个有错误提示`, 'bad');
      else toast(`已解析 ${parsedList.length} 个文件，可继续追加或直接导入`, 'ok');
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

      // 1) 迁移包增量合并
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

      // 2) 多文件题目批量导入到同一个题库
      let totalAdded = 0;
      let totalSkipped = 0;
      let totalWarnings = 0;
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
          totalWarnings += r.warnings.length;
        }
      }

      // 移除已导入的条目
      const importedIds = new Set(selectedEntries.map((e) => e.id));
      setEntries((prev) => prev.filter((e) => !importedIds.has(e.id)));
      setActiveId(null);

      if (questionEntries.length > 0) {
        toast(
          `成功导入 ${totalAdded} 题${totalSkipped ? `（跳过重复 ${totalSkipped} 题）` : ''}${totalWarnings ? `，${totalWarnings} 条提醒可稍后核对` : ''}`,
          'ok',
        );
        navigate({ name: 'bank', bankId });
      } else if (combinedMerge) {
        toast('迁移包已合并导入', 'ok');
      }
    } catch (e) {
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
      toast(`成功导入 ${r.added} 题${r.skipped ? `（跳过重复 ${r.skipped} 题）` : ''}${r.warnings.length ? `，${r.warnings.length} 条提醒请检查` : ''}`, 'ok');
      setText('');
      setDetachedAns('');
      navigate({ name: 'bank', bankId });
    } catch (e) {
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

  const doExport = async (fmt: 'zip' | 'json' | 'xlsx' | 'md') => {
    const ids = Array.from(exportIds);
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
      if (fmt === 'zip' && withProgress && ids.length === banks.length) setPrefs({ lastBackupAt: Date.now() });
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

  return (
    <div className="mx-auto max-w-6xl overflow-x-hidden px-4 py-5 sm:px-8 sm:py-8">
      <h1 className="text-xl font-bold sm:text-2xl">导入 / 导出</h1>

      <div className="mt-5 grid min-w-0 gap-5 lg:grid-cols-[1fr_320px]">
        {/* 导入主卡片 */}
        <Card className="min-w-0 overflow-hidden p-4 sm:p-6">
          <div className="mb-4 flex items-center gap-2 text-base font-semibold">
            <Upload size={18} /> 导入题库
          </div>

          <div className="mb-4 grid gap-3 sm:grid-cols-2">
            <Field label="目标题库">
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
              <Field label="新题库名称">
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="留空自动按文件名命名" />
              </Field>
            )}
          </div>

          <div className="mb-4 flex gap-1 rounded-theme bg-surface2 p-1 text-sm">
            {(
              [
                ['files', '上传文件', Layers],
                ['text', '粘贴文本', FileText],
              ] as const
            ).map(([k, label, Icon]) => (
              <button
                key={k}
                type="button"
                onClick={() => setMode(k)}
                className={cx('flex flex-1 items-center justify-center gap-1.5 rounded-theme py-1.5 transition', mode === k ? 'bg-surface font-medium shadow-sm' : 'text-muted')}
              >
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>

          {mode === 'files' ? (
            <div className="space-y-4">
              {/* 多文件拖放区 */}
              <div
                className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-primary/35 bg-primary-soft/25 px-5 py-6 text-center transition-colors hover:border-primary hover:bg-primary-soft/45"
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
                }}
              >
                {parsingLabel ? (
                  <>
                    <Loader2 size={28} className="animate-spin text-primary" />
                    <div className="text-sm font-medium">{parsingLabel}</div>
                  </>
                ) : (
                  <>
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-soft text-primary">
                      <FileUp size={22} />
                    </div>
                    <div className="text-sm font-semibold text-fg">{entries.length ? '继续添加文件' : '选择或拖入题库文件'}</div>
                    <div className="text-xs text-muted">Word · PDF · Excel · Markdown · .qbank.zip</div>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => fileRef.current?.click()} disabled={busy}>
                  添加更多文件
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<FileSpreadsheet size={14} />}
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
                >
                  下载 Excel 模板
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<FileCode2 size={14} />}
                  onClick={async () => {
                    try {
                      const msg = await downloadBlob(new Blob([MD_HELP], { type: 'text/markdown' }), 'Markdown题库格式说明.md');
                      triggerFeedback('ok');
                      toast(msg, 'ok');
                    } catch (e) {
                      triggerFeedback('bad');
                      toast('导出失败：' + (e as Error).message, 'bad');
                    }
                  }}
                >
                  下载文本排版说明
                </Button>
                {entries.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto text-muted"
                    onClick={() => {
                      setEntries([]);
                      setActiveId(null);
                    }}
                  >
                    清空队列
                  </Button>
                )}
              </div>

              {/* 多文件队列 + 当前文件预览 */}
              {entries.length > 0 && (
                <>
                  <div className="space-y-1.5 rounded-theme border border-line bg-surface2/50 p-3">
                    <div className="mb-1 flex items-center justify-between text-xs text-muted">
                      <span>待导入文件队列（共 {entries.length} 个，点击某文件可预览与微调）</span>
                      <span>
                        已选 {selectedEntries.length} 个 · {selectedQuestionCount} 题
                      </span>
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
                            'flex cursor-pointer items-center gap-2.5 rounded-theme border px-3 py-2 text-sm transition',
                            isActive ? 'border-primary bg-surface shadow-sm' : 'border-transparent bg-surface/60 hover:bg-surface',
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
                                  {e.metaHint} · {fmtSize(e.size)} · 识别 <b className="text-fg">{qCount}</b> 题
                                  {wCount > 0 && <span className="ml-2 text-warn">{wCount} 条提醒</span>}
                                </>
                              )}
                            </div>
                          </div>
                          <IconButton
                            title="从队列移除"
                            onClick={(ev) => {
                              ev.stopPropagation();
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

                  {/* 多文件组织策略 */}
                  {selectedEntries.some((e) => e.kind === 'questions') && (
                    <div className="space-y-0.5 rounded-theme border border-line px-4 py-2.5">
                      <Toggle checked={dedupe} onChange={setDedupe} label="自动跳过重复题" />
                      <Toggle checked={autoTag} onChange={setAutoTag} label="自动提取解析中的【考点】为标签" />
                      <Toggle checked={chapterPerFile} onChange={setChapterPerFile} label="按文件名自动创建章节" />
                      <Toggle checked={paperPerFile} onChange={setPaperPerFile} label="同时为每个文件生成真题套卷" />
                    </div>
                  )}

                  {/* 当前选中文件预览 / 文本微调 */}
                  {activeEntry && activeEntry.kind === 'questions' && !activeEntry.error && (
                    <div className="min-w-0 space-y-3 overflow-hidden rounded-theme border border-line p-3.5 sm:p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 break-all text-sm font-semibold">
                          预览：{activeEntry.fileName}（{countParsedItems(activeEntry.items)} 题）
                        </div>
                        {activeEntry.rawText !== undefined && (
                          <div className="flex gap-1 rounded-theme bg-surface2 p-0.5 text-xs">
                            <button
                              type="button"
                              onClick={() => setPreviewTab('preview')}
                              className={cx('rounded px-2.5 py-1', previewTab === 'preview' ? 'bg-surface font-medium shadow-sm' : 'text-muted')}
                            >
                              切题预览
                            </button>
                            <button
                              type="button"
                              onClick={() => setPreviewTab('raw')}
                              className={cx(
                                'flex items-center gap-1 rounded px-2.5 py-1',
                                previewTab === 'raw' ? 'bg-surface font-medium shadow-sm' : 'text-muted',
                              )}
                            >
                              <SlidersHorizontal size={12} /> 微调文本 / 附加答案区
                            </button>
                          </div>
                        )}
                      </div>

                      {activeWarnings.length > 0 && (
                        <div className="max-h-32 overflow-y-auto rounded-theme border border-warn/40 bg-warn-soft px-3 py-2 text-xs">
                          <div className="mb-1 font-semibold text-warn">{activeWarnings.length} 条提醒</div>
                          {activeWarnings.slice(0, 20).map((w, i) => (
                            <div key={i}>• {w}</div>
                          ))}
                          {activeWarnings.length > 20 && <div className="opacity-70">… 还有 {activeWarnings.length - 20} 条</div>}
                        </div>
                      )}

                      {previewTab === 'raw' && activeEntry.rawText !== undefined ? (
                        <div className="space-y-3">
                          <Field label="从文档提取的文本（可直接修正排版，实时重新切题）">
                            <Textarea
                              rows={12}
                              className="font-mono text-xs"
                              value={activeEntry.rawText}
                              onChange={(ev) => {
                                const val = ev.target.value;
                                setEntries((prev) => prev.map((x) => (x.id === activeEntry.id ? reparseEntryText(x, val) : x)));
                              }}
                            />
                          </Field>
                          <Field
                            label="可选：附加独立答案区（若答案在另一份文件中，可粘贴到这里按题号自动配对）"
                            hint="支持“1-5 ABCDA”、“1.A 2.BC 3.对”或逐题“1. B 解析：…”"
                          >
                            <Textarea
                              rows={5}
                              className="font-mono text-xs"
                              placeholder="例如：1-5 ABCDA  6-10 BCDAB"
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
                </>
              )}

              <div className="flex items-center justify-between border-t border-line pt-4">
                <span className="text-xs text-muted">
                  {selectedEntries.length ? `已选 ${selectedEntries.length} 个文件${selectedQuestionCount ? ` · ${selectedQuestionCount} 题` : ''}${selectedQbankCount ? ` · ${selectedQbankCount} 包` : ''}` : ''}
                </span>
                <Button variant="primary" icon={<CheckCircle2 size={16} />} onClick={doImportFiles} disabled={!selectedEntries.length || busy}>
                  导入{selectedEntries.length ? `（${selectedEntries.length}）` : ''}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 xl:grid-cols-2">
                <div className="space-y-2">
                  <Textarea
                    rows={16}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    className="font-mono text-[13px]"
                    placeholder={'把试卷文本直接粘贴到这里，右侧实时预览切题结果（文末带“参考答案”也会自动配对）。\n\n' + MD_HELP}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setText(SAMPLE_MARKDOWN)}>
                      填入示例
                    </Button>
                    <Button size="sm" variant={showDetached ? 'soft' : 'ghost'} onClick={() => setShowDetached((v) => !v)}>
                      {showDetached ? '隐藏独立答案区' : '＋ 分离式答案区'}
                    </Button>
                  </div>
                  {showDetached && (
                    <Field label="独立答案区（按题号自动回填到上方题目）" hint="支持 1-5 ABCDA / 1.A 2.BC / 1. B 解析：…">
                      <Textarea
                        rows={5}
                        className="font-mono text-xs"
                        value={detachedAns}
                        onChange={(e) => setDetachedAns(e.target.value)}
                        placeholder="把试卷末尾或另一份文件的答案粘贴在这里…"
                      />
                    </Field>
                  )}
                  <Toggle checked={dedupe} onChange={setDedupe} label="自动跳过题库内已存在的重复题" />
                  <Toggle checked={autoTag} onChange={setAutoTag} label="自动将解析中的【考点】提取为题目标签" />
                  <Toggle checked={dropFirst} onChange={setDropFirst} label="把一级标题（#）视为试卷名，不建章节" />
                </div>
                <PreviewList items={textParsed.items} />
              </div>

              {textParsed.warnings.length > 0 && (
                <div className="max-h-36 overflow-y-auto rounded-theme border border-warn/40 bg-warn-soft px-4 py-3 text-xs">
                  <div className="mb-1 font-semibold text-warn">{textParsed.warnings.length} 条提醒（仍可导入，导入后可再编辑）</div>
                  {textParsed.warnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-3 border-t border-line pt-4">
                <div className="flex flex-1 flex-wrap gap-1.5 text-xs">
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
            <div className="mt-4 rounded-theme border border-ok/40 bg-ok-soft px-4 py-3 text-sm">
              <div className="mb-1 font-semibold text-ok">增量合并完成</div>
              涉及 {mergeReport.banks} 个题库 · 新增题目 {mergeReport.questionsAdded} · 更新题目 {mergeReport.questionsUpdated} · 新增作答记录{' '}
              {mergeReport.attemptsAdded} · 新增图片 {mergeReport.mediaAdded}
            </div>
          )}
        </Card>

        {/* 右侧导出与说明 */}
        <div className="min-w-0 space-y-5">
          <Card className="min-w-0 p-4 sm:p-6">
            <div className="mb-4 flex items-center gap-2 text-base font-semibold">
              <Download size={18} /> 导出 / 备份
            </div>
            <div className="mb-3 max-h-56 space-y-1 overflow-y-auto">
              {banks.length === 0 && <div className="text-sm text-muted">暂无题库</div>}
              {banks.map((b) => (
                <label key={b.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface2">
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
                  <span className="truncate">{b.name}</span>
                </label>
              ))}
            </div>
            <Toggle checked={withProgress} onChange={setWithProgress} label="包含学习进度" />
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-1">
              <Button variant="primary" className="col-span-2 w-full sm:col-span-1" icon={busy ? <Loader2 size={15} className="animate-spin" /> : <Archive size={15} />} onClick={() => doExport('zip')} disabled={busy || !exportIds.size}>
                {busy ? '正在生成文件…' : '导出备份 .qbank.zip'}
              </Button>
              <Button className="w-full" icon={<FileSpreadsheet size={15} />} onClick={() => doExport('xlsx')} disabled={busy || !exportIds.size}>
                Excel
              </Button>
              <Button className="w-full" icon={<FileCode2 size={15} />} onClick={() => doExport('md')} disabled={busy || !exportIds.size}>
                Markdown
              </Button>
              <Button className="col-span-2 w-full sm:col-span-1" icon={<FileJson size={15} />} onClick={() => doExport('json')} disabled={busy || !exportIds.size}>
                JSON（无图片）
              </Button>
            </div>
            <div className="mt-3 space-y-1 text-xs text-muted">
              <div>上次完整备份：{prefs.lastBackupAt ? new Date(prefs.lastBackupAt).toLocaleString() : '从未'}</div>
              <div className="md:hidden">导出后将弹出系统分享/保存面板，并尝试同步存至 Documents/QuizStudio/。</div>
            </div>
          </Card>

          <details className="rounded-theme border border-line/80 bg-surface px-4 py-3 text-xs text-muted">
            <summary className="flex cursor-pointer items-center gap-2 font-medium text-fg">
              <ShieldCheck size={15} className="text-ok" /> 格式支持说明
            </summary>
            <ul className="mt-2.5 list-disc space-y-1.5 pl-4 leading-relaxed">
              <li>Word 支持 .docx（含内嵌图），PDF 支持文本层离线解析与文末参考答案配对。</li>
              <li>支持一次多选 Word / PDF / Excel / Markdown 导入同一题库。</li>
            </ul>
          </details>
        </div>
      </div>
    </div>
  );
}

function PreviewList({ items }: { items: ParsedQuestion[] }) {
  const LIMIT = 60;
  if (!items.length) {
    return (
      <div className="flex min-h-40 items-center justify-center rounded-theme border border-dashed border-line text-sm text-muted">
        未识别到题目（可在“微调文本”检查提取内容）
      </div>
    );
  }
  // 统计基于完整 items（不受下面 60 条渲染上限影响）
  const answerable = countParsedItems(items);
  const withAnalysis = countWithAnalysis(items);
  let n = 0;
  const render = (p: ParsedQuestion, child = false): React.ReactNode => {
    n++;
    if (n > LIMIT) return null;
    return (
      <div key={`${p.line}-${n}`} className={cx('min-w-0 overflow-hidden rounded-theme border px-3 py-2 text-sm', p.warnings.length ? 'border-warn/60' : 'border-line', child && 'ml-4')}>
        <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <Badge tone={p.type === 'material' ? 'warn' : 'primary'}>{QUESTION_TYPE_LABEL[p.type]}</Badge>
          {p.num !== undefined && <span>#{p.num}</span>}
          {p.chapterPath.length > 0 && <span className="truncate">{p.chapterPath.join(' / ')}</span>}
          {p.tags.slice(0, 3).map((t) => (
            <span key={t}>#{t}</span>
          ))}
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
          <div className="mt-1 line-clamp-2 text-xs text-muted" title={plainSnippet(p.analysis, 300)}>
            <span className="font-medium text-primary">解析：</span>
            {plainSnippet(p.analysis, 120)}
          </div>
        )}
        {p.children.map((c) => render(c, true))}
      </div>
    );
  };
  return (
    <div className="max-h-[480px] space-y-2 overflow-y-auto pr-1">
      <div className="sticky top-0 z-10 rounded-theme bg-surface/95 px-1 py-1 text-xs text-muted backdrop-blur">
        识别 <b className="text-fg">{answerable}</b> 题 · 含解析 <b className={withAnalysis > 0 ? 'text-ok' : 'text-muted'}>{withAnalysis}</b> 题
      </div>
      {items.map((p) => render(p))}
      {n > LIMIT && <div className="py-2 text-center text-xs text-muted">仅预览前 {LIMIT} 题，导入时将全部导入</div>}
    </div>
  );
}
