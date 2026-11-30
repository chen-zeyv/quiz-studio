import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer } from 'lucide-react';
import { QUESTION_TYPE_LABEL, type Question } from '../db/types';
import { parseAnalysisSections } from '../core/analysis';
import { RichText } from './RichText';
import { Badge, Button, Modal, Toggle } from './ui';

function formatAnswerText(q: Question): string {
  if (q.type === 'single' || q.type === 'multiple') {
    return q.answer
      .map((id) => {
        const idx = q.options.findIndex((o) => o.id === id);
        return idx >= 0 ? String.fromCharCode(65 + idx) : id;
      })
      .join('');
  }
  if (q.type === 'judge') {
    return q.answer[0] === 'true' ? '正确（√）' : q.answer[0] === 'false' ? '错误（×）' : '—';
  }
  if (q.type === 'fill') return q.answer.join('；');
  return q.answer[0] ?? '—';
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
  const [showAnswer, setShowAnswer] = useState(true);
  const [cramOnly, setCramOnly] = useState(false);

  useEffect(() => {
    if (!open) return;
    document.body.classList.add('printing-sheet');
    return () => document.body.classList.remove('printing-sheet');
  }, [open]);

  const printableQuestions = questions.filter((q) => q.type !== 'material');

  const sheetContent = (
    <div className="space-y-4 text-sm text-fg">
      <div className="border-b border-line pb-3">
        <div className="text-lg font-bold">{title}</div>
        <div className="mt-1 text-xs text-muted">
          共 {printableQuestions.length} 题 · {showAnswer ? (cramOnly ? '口诀与易错点速背版' : '含答案与完整解析') : '空白刷题卷'} · 生成于{' '}
          {new Date().toLocaleDateString()}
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

              {showAnswer && (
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
    </div>
  );

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="打印 / 另存为 PDF"
        width={760}
        footer={
          <>
            <Button onClick={onClose}>关闭</Button>
            <Button variant="primary" icon={<Printer size={15} />} disabled={!printableQuestions.length} onClick={() => window.print()}>
              打印 / 另存为 PDF
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-2 rounded-theme border border-line bg-bg/60 p-3.5 sm:grid-cols-2">
            <Toggle checked={showAnswer} onChange={setShowAnswer} label="显示答案与解析" hint="关闭可输出空白练习卷" />
            <Toggle
              checked={cramOnly}
              onChange={setCramOnly}
              label="仅保留考点、口诀与易错点"
              hint="适合结构化解析题库的考前精简打印"
            />
          </div>

          <div className="max-h-[55vh] overflow-y-auto rounded-theme border border-line bg-surface p-5">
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
