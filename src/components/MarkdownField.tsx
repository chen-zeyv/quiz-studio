import { useRef, useState } from 'react';
import { Eye, ImagePlus, Pencil, Sigma } from 'lucide-react';
import { putMedia } from '../db/repo';
import { RichText } from './RichText';
import { Textarea, cx, toast } from './ui';

/** Markdown 输入框：编辑 / 预览切换，支持粘贴或选择图片（存入本地媒体库） */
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
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const insert = (snippet: string) => {
    const el = ref.current;
    if (!el) return onChange(value + snippet);
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = value.slice(0, start) + snippet + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = el.selectionEnd = start + snippet.length;
    });
  };

  const addImages = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    try {
      const parts: string[] = [];
      for (const f of imgs) parts.push(`![](media:${await putMedia(f)})`);
      insert(parts.join('\n'));
    } catch (e) {
      toast('图片保存失败：' + (e as Error).message, 'bad');
    }
  };

  return (
    <div className="overflow-hidden rounded-theme border border-line focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30">
      <div className="flex items-center gap-1 border-b border-line bg-surface2 px-2 py-1 text-xs text-muted">
        <button type="button" className={cx('flex items-center gap-1 rounded px-2 py-1', !preview && 'bg-surface text-fg')} onClick={() => setPreview(false)}>
          <Pencil size={12} /> 编辑
        </button>
        <button type="button" className={cx('flex items-center gap-1 rounded px-2 py-1', preview && 'bg-surface text-fg')} onClick={() => setPreview(true)}>
          <Eye size={12} /> 预览
        </button>
        <span className="mx-1 h-4 w-px bg-line" />
        <button type="button" className="flex items-center gap-1 rounded px-2 py-1 hover:bg-surface" onClick={() => fileRef.current?.click()} title="插入图片（也可直接粘贴）">
          <ImagePlus size={12} /> 图片
        </button>
        <button type="button" className="flex items-center gap-1 rounded px-2 py-1 hover:bg-surface" onClick={() => insert('$  $')} title="插入行内公式 $...$，独立公式用 $$...$$">
          <Sigma size={12} /> 公式
        </button>
        <span className="ml-auto hidden sm:inline">支持 Markdown · $LaTeX$ · ```代码```</span>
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
        <div className="min-h-24 bg-surface px-3 py-2">{value ? <RichText text={value} /> : <span className="text-sm text-muted">（空）</span>}</div>
      ) : (
        <Textarea
          ref={ref}
          rows={rows}
          value={value}
          autoFocus={autoFocus}
          placeholder={placeholder}
          className="rounded-none border-0 font-mono text-[13px] focus:ring-0"
          onChange={(e) => onChange(e.target.value)}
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
