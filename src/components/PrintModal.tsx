import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Printer } from 'lucide-react';
import { QUESTION_TYPE_LABEL, type Question } from '../db/types';
import { parseAnalysisSections } from '../core/analysis';
import { blankAlternatives } from '../core/grading';
import { triggerFeedback } from '../core/feedback';
import { getPlatform } from '../core/platform';
import { downloadBlob, inlineMediaMarkdown } from '../io/qbank';
import { RichText } from './RichText';
import { Badge, Button, Modal, Toggle, cx, toast } from './ui';

type AnswerLayout = 'inline' | 'end' | 'none';

function formatAnswerText(q: Question): string {
  if (q.type === 'single' || q.type === 'multiple') {
    const letters = q.options
      .map((o, idx) => (q.answer.includes(o.id) ? String.fromCharCode(65 + idx) : null))
      .filter(Boolean)
      .join('');
    return letters || '—';
  }
  if (q.type === 'judge') {
    return q.answer[0] === 'true' ? '正确（√）' : q.answer[0] === 'false' ? '错误（×）' : '—';
  }
  if (q.type === 'fill') return q.answer.map((a) => blankAlternatives(a).join(' / ')).join('；') || '—';
  return q.answer[0] ?? '—';
}

function buildPrintableMarkdown(
  title: string,
  questions: Question[],
  parents: Map<string, Question> | undefined,
  answerLayout: AnswerLayout,
  cramOnly: boolean,
): string {
  const lines: string[] = [`# ${title}`, '', `> 共 ${questions.length} 题 · 生成于 ${new Date().toLocaleDateString()}`, ''];
  const endAnswers: string[] = [];

  questions.forEach((q, idx) => {
    const parent = q.parentId ? parents?.get(q.parentId) : undefined;
    const prevParentId = idx > 0 ? questions[idx - 1].parentId : undefined;
    if (parent && parent.id !== prevParentId) {
      lines.push(`> **【共用材料】** ${parent.stem.trim()}`, '');
    }
    lines.push(`${idx + 1}. [${QUESTION_TYPE_LABEL[q.type]}] ${q.stem.trim()}`);
    if (q.options.length > 0) {
      q.options.forEach((o, oi) => lines.push(`   ${String.fromCharCode(65 + oi)}. ${o.text.trim()}`));
    }
    const ans = formatAnswerText(q);
    const parsed = q.analysis ? parseAnalysisSections(q.analysis) : null;
    const cramSections = parsed?.sections.filter((s) => s.kind === 'mnemonic' || s.kind === 'pitfall' || s.kind === 'term') ?? [];
    const analysisStr =
      cramOnly && cramSections.length > 0
        ? cramSections.map((s) => `【${s.title}】${s.text}`).join('；')
        : q.analysis.trim();

    if (answerLayout === 'inline') {
      lines.push(`   - **答案**：${ans}`);
      if (analysisStr) lines.push(`   - **解析**：${analysisStr}`);
    } else if (answerLayout === 'end') {
      endAnswers.push(`${idx + 1}. **${ans}**${analysisStr ? ` — ${analysisStr}` : ''}`);
    }
    lines.push('');
  });

  if (answerLayout === 'end' && endAnswers.length > 0) {
    lines.push('---', '', '## 参考答案与解析', '', ...endAnswers, '');
  }
  return lines.join('\n');
}

export function PrintModal({
  open,
  onClose,
  title,
  questions,
  parents,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  questions: Question[];
  parents?: Map<string, Question>;
}) {
  const [answerLayout, setAnswerLayout] = useState<AnswerLayout>('inline');
  const [cramOnly, setCramOnly] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    document.body.classList.add('printing-sheet');
    return () => document.body.classList.remove('printing-sheet');
  }, [open]);

  const printableQuestions = questions.filter((q) => q.type !== 'material');
  const layoutLabel =
    answerLayout === 'none'
      ? '空白刷题卷'
      : answerLayout === 'end'
        ? cramOnly
          ? '卷尾附口诀速背答案'
          : '卷尾附参考答案与解析'
        : cramOnly
          ? '口诀与易错点速背版'
          : '含答案与完整解析';

  const exportMarkdownSheet = async () => {
    setExporting(true);
    try {
      const rawMd = buildPrintableMarkdown(title, printableQuestions, parents, answerLayout, cramOnly);
      const md = await inlineMediaMarkdown(rawMd);
      const safe = (title || '刷题试卷').replace(/[\\/:*?"<>|]/g, '_');
      const msg = await downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${safe}.md`);
      triggerFeedback('ok');
      toast(msg, 'ok');
    } catch (e) {
      triggerFeedback('bad');
      toast('导出失败：' + (e as Error).message, 'bad');
    } finally {
      setExporting(false);
    }
  };

  const sheetContent = (
    <div className="space-y-4 text-sm text-fg">
      <div className="border-b border-line pb-3">
        <div className="text-lg font-bold">{title}</div>
        <div className="mt-1 text-xs text-muted">
          共 {printableQuestions.length} 题 · {layoutLabel} · 生成于 {new Date().toLocaleDateString()}
        </div>
      </div>

      <div className="space-y-5">
        {printableQuestions.map((q, idx) => {
          const parent = q.parentId ? parents?.get(q.parentId) : undefined;
          const prevParentId = idx > 0 ? printableQuestions[idx - 1].parentId : undefined;
          const showParent = !!parent && parent.id !== prevParentId;
          const parsed = q.analysis ? parseAnalysisSections(q.analysis) : null;
          const cramSections = parsed?.sections.filter((s) => s.kind === 'mnemonic' || s.kind === 'pitfall' || s.kind === 'term') ?? [];

          return (
            <div key={q.id} className="print-question space-y-2 border-b border-line/60 pb-4 last:border-b-0">
              {showParent && parent && (
                <div className="mb-2 rounded-lg border border-line bg-bg/60 p-3 text-xs">
                  <div className="mb-1 font-semibold text-muted">【共用材料】</div>
                  <RichText text={parent.stem} />
                </div>
              )}

              <div className="flex items-start gap-2">
                <span className="shrink-0 font-semibold tabular-nums">{idx + 1}.</span>
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex flex-wrap items-center gap-1.5">
                    <Badge>{QUESTION_TYPE_LABEL[q.type]}</Badge>
                    {q.tags.slice(0, 3).map((t) => (
                      <span key={t} className="text-[11px] text-muted">
                        #{t}
                      </span>
                    ))}
                  </div>
                  <RichText text={q.stem} />
                </div>
              </div>

              {q.options.length > 0 && (
                <div className="grid gap-1.5 pl-5 sm:grid-cols-2">
                  {q.options.map((o, oi) => (
                    <div key={o.id} className="flex items-start gap-1.5">
                      <span className="shrink-0 font-semibold">{String.fromCharCode(65 + oi)}.</span>
                      <div className="min-w-0 flex-1">
                        <RichText text={o.text} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {answerLayout === 'inline' && (
                <div className="mt-2 rounded-lg bg-bg/70 px-3.5 py-2.5 pl-5 text-xs">
                  <div className="font-semibold text-ok">参考答案：{formatAnswerText(q)}</div>
                  {q.analysis && (
                    <div className="mt-1.5 space-y-1 text-fg">
                      {cramOnly && cramSections.length > 0 ? (
                        cramSections.map((sec, si) => (
                          <div key={si}>
                            <span className="font-semibold text-primary">【{sec.title}】</span>
                            <span>{sec.text}</span>
                          </div>
                        ))
                      ) : (
                        <RichText text={q.analysis} />
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {answerLayout === 'end' && printableQuestions.length > 0 && (
        <div className="mt-6 border-t-2 border-line pt-5">
          <div className="mb-3 text-base font-bold">参考答案与解析</div>
          <div className="space-y-2.5 text-xs">
            {printableQuestions.map((q, idx) => {
              const parsed = q.analysis ? parseAnalysisSections(q.analysis) : null;
              const cramSections = parsed?.sections.filter((s) => s.kind === 'mnemonic' || s.kind === 'pitfall' || s.kind === 'term') ?? [];
              return (
                <div key={`ans-${q.id}`} className="print-question rounded-lg bg-bg/60 px-3.5 py-2.5">
                  <div className="font-semibold text-ok tabular-nums">
                    {idx + 1}. {formatAnswerText(q)}
                  </div>
                  {q.analysis && (
                    <div className="mt-1 space-y-0.5 text-fg">
                      {cramOnly && cramSections.length > 0 ? (
                        cramSections.map((sec, si) => (
                          <div key={si}>
                            <span className="font-semibold text-primary">【{sec.title}】</span>
                            <span>{sec.text}</span>
                          </div>
                        ))
                      ) : (
                        <RichText text={q.analysis} />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={getPlatform().isCapacitor && getPlatform().isAndroid ? '导出试卷' : '打印 / 导出试卷'}
        width={760}
        footer={
          getPlatform().isCapacitor && getPlatform().isAndroid ? (
            <>
              <Button onClick={onClose}>关闭</Button>
              <Button variant="primary" icon={<Download size={15} />} disabled={!printableQuestions.length || exporting} onClick={exportMarkdownSheet}>
                导出 Markdown 试卷
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onClose}>关闭</Button>
              <Button icon={<Download size={15} />} disabled={!printableQuestions.length || exporting} onClick={exportMarkdownSheet}>
                导出 Markdown
              </Button>
              <Button variant="primary" icon={<Printer size={15} />} disabled={!printableQuestions.length} onClick={() => window.print()}>
                打印 / PDF
              </Button>
            </>
          )
        }
      >
        <div className="space-y-4">
          <div className="space-y-3 rounded-theme border border-line bg-bg/60 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">答案排布</span>
              <div className="flex gap-1 rounded-theme bg-surface2 p-0.5 text-xs">
                {(
                  [
                    ['inline', '紧跟每题'],
                    ['end', '集中附卷尾'],
                    ['none', '空白刷题卷'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      triggerFeedback('tap');
                      setAnswerLayout(k);
                    }}
                    className={cx(
                      'rounded-md px-2.5 py-1 transition-colors',
                      answerLayout === k ? 'bg-surface font-medium text-fg shadow-2xs' : 'text-muted hover:text-fg',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {answerLayout !== 'none' && <Toggle checked={cramOnly} onChange={setCramOnly} label="仅显示考点、口诀与易错点" />}
          </div>

          <div className="max-h-[52vh] overflow-y-auto rounded-theme border border-line bg-surface p-5">
            {printableQuestions.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted">当前没有可打印的题目</div>
            ) : (
              sheetContent
            )}
          </div>
        </div>
      </Modal>

      {open &&
        printableQuestions.length > 0 &&
        createPortal(<div className="print-only-sheet">{sheetContent}</div>, document.body)}
    </>
  );
}
