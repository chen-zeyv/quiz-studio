import { useRef, useState } from 'react';
import { Bold, Code, Eye, ImagePlus, Minus, Pencil, Sigma } from 'lucide-react';
import { stageMedia } from '../db/repo';
import { RichText } from './RichText';
import { Textarea, cx, toast } from './ui';

/** Markdown 输入框：编辑 / 预览切换，支持粘贴、选择或拖拽图片（先暂存内存，保存题目时正式落盘） */
export function MarkdownField({
  value,
  onChange,
  placeholder,
  rows = 4,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
}) {
  const [preview, setPreview] = useState(false);
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const insert = (before: string, after = '', fallback = '') => {
    const el = ref.current;
    if (!el) return onChange(value + before + fallback + after);
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const sel = value.slice(start, end) || fallback;
    const next = value.slice(0, start) + before + sel + after + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + before.length;
      const cursorEnd = cursorStart + sel.length;
      el.selectionStart = cursorStart;
      el.selectionEnd = cursorEnd;
    });
  };

  const addImages = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    try {
      const parts: string[] = [];
      for (const f of imgs) parts.push(`![](media:${await stageMedia(f)})`);
      insert(parts.join('\n'));
      toast(`已插入 ${imgs.length} 张图片`, 'ok');
    } catch (e) {
      toast('图片保存失败：' + (e as Error).message, 'bad');
    }
  };

  return (
    <div
      className={cx(
        'overflow-hidden rounded-theme border transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/25',
        dragging ? 'border-primary bg-primary-soft/20' : 'border-line',
      )}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        setDragging(false);
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          addImages(Array.from(e.dataTransfer.files));
        }
      }}
    >
      <div className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-line bg-surface2 px-2 py-1 text-xs text-muted">
        <button type="button" className={cx('flex shrink-0 items-center gap-1 rounded px-2 py-1', !preview && 'bg-surface font-medium text-fg')} onClick={() => setPreview(false)}>
          <Pencil size={12} /> 编辑
        </button>
        <button type="button" className={cx('flex shrink-0 items-center gap-1 rounded px-2 py-1', preview && 'bg-surface font-medium text-fg')} onClick={() => setPreview(true)}>
          <Eye size={12} /> 预览
        </button>
        <span className="mx-1 h-4 w-px shrink-0 bg-line" />
        <button type="button" className="flex shrink-0 items-center gap-1 rounded px-2 py-1 hover:bg-surface hover:text-fg" onClick={() => insert('**', '**', '重点')} title="加粗">
          <Bold size={12} />
        </button>
        <button type="button" className="flex shrink-0 items-center gap-1 rounded px-2 py-1 hover:bg-surface hover:text-fg" onClick={() => insert('`', '`', 'code')} title="行内代码">
          <Code size={12} />
        </button>
        <button type="button" className="flex shrink-0 items-center gap-1 rounded px-2 py-1 hover:bg-surface hover:text-fg" onClick={() => insert(' ____ ')} title="插入填空横线">
          <Minus size={12} /> 填空
        </button>
        <button type="button" className="flex shrink-0 items-center gap-1 rounded px-2 py-1 hover:bg-surface hover:text-fg" onClick={() => insert('$', '$', 'x^2')} title="插入公式">
          <Sigma size={12} /> 公式
        </button>
        <button type="button" className="flex shrink-0 items-center gap-1 rounded px-2 py-1 hover:bg-surface hover:text-fg" onClick={() => fileRef.current?.click()} title="插入图片（支持粘贴或拖入）">
          <ImagePlus size={12} /> 图片
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            addImages(Array.from(e.target.files ?? []));
            e.target.value = '';
          }}
        />
      </div>
      {preview ? (
        <div className="min-h-24 bg-surface px-3.5 py-2.5">{value ? <RichText text={value} /> : <span className="text-sm text-muted">（空）</span>}</div>
      ) : (
        <Textarea
          ref={ref}
          rows={rows}
          value={value}
          autoFocus={autoFocus}
          placeholder={placeholder}
          className="rounded-none border-0 font-mono text-[13px] focus:ring-0"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
              e.preventDefault();
              insert('**', '**', '重点');
            } else if ((e.ctrlKey || e.metaKey) && e.key === '`') {
              e.preventDefault();
              insert('`', '`', 'code');
            } else if (e.key === 'Tab' && !e.shiftKey) {
              e.preventDefault();
              insert('  ');
            }
          }}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (files.some((f) => f.type.startsWith('image/'))) {
              e.preventDefault();
              addImages(files);
            }
          }}
        />
      )}
    </div>
  );
}
