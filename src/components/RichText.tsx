import { memo, useEffect, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { Minus, Plus, RotateCcw, X } from 'lucide-react';
import { mediaUrl } from '../db/repo';
import { cx, useModalLayer } from './ui';

function ImageLightbox({ src, alt, onClose }: { src: string; alt?: string; onClose: () => void }) {
  const [scale, setScale] = useState(1);
  useModalLayer(true, onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        e.stopPropagation();
        setScale((s) => Math.min(3, +(s + 0.5).toFixed(2)));
      } else if (e.key === '-') {
        e.preventDefault();
        e.stopPropagation();
        setScale((s) => Math.max(1, +(s - 0.5).toFixed(2)));
      } else if (e.key === '0') {
        e.preventDefault();
        e.stopPropagation();
        setScale(1);
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' '].includes(e.key)) {
        // 防止大图预览时方向键/回车穿透到底层刷题页误切题
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const toggleZoom = (e: React.MouseEvent) => {
    e.stopPropagation();
    setScale((s) => (s > 1 ? 1 : 2));
  };

  return (
    <div
      className="no-print animate-modal-in pt-safe pb-safe fixed inset-0 z-[80] flex items-center justify-center overflow-auto bg-black/88 p-4 backdrop-blur-xs"
      onClick={onClose}
      onWheel={(e) => {
        if (Math.abs(e.deltaY) < 4) return;
        setScale((s) => Math.max(1, Math.min(3, +(s + (e.deltaY < 0 ? 0.25 : -0.25)).toFixed(2))));
      }}
      role="dialog"
      aria-modal="true"
    >
      <button
        type="button"
        aria-label="关闭预览"
        onClick={onClose}
        className="fixed right-4 top-[calc(1rem+env(safe-area-inset-top,0px))] z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
      >
        <X size={20} />
      </button>

      <img
        src={src}
        alt={alt ?? ''}
        onClick={toggleZoom}
        style={{ transform: `scale(${scale})`, transformOrigin: 'center center' }}
        className={cx(
          'max-h-[82dvh] max-w-[94vw] rounded-xl border border-white/15 object-contain shadow-2xl transition-transform duration-150',
          scale > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in',
        )}
      />

      <div
        onClick={(e) => e.stopPropagation()}
        className="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))] left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/60 px-2.5 py-1.5 text-xs text-white backdrop-blur-md"
      >
        <button
          type="button"
          aria-label="缩小"
          disabled={scale <= 1}
          onClick={() => setScale((s) => Math.max(1, +(s - 0.5).toFixed(2)))}
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-35"
        >
          <Minus size={14} />
        </button>
        <span className="min-w-11 text-center font-medium tabular-nums">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          aria-label="放大"
          disabled={scale >= 3}
          onClick={() => setScale((s) => Math.min(3, +(s + 0.5).toFixed(2)))}
          className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-35"
        >
          <Plus size={14} />
        </button>
        {scale > 1 && (
          <button
            type="button"
            aria-label="还原"
            onClick={() => setScale(1)}
            className="ml-0.5 flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15"
          >
            <RotateCcw size={13} />
          </button>
        )}
      </div>
    </div>
  );
}

function ZoomableImage({ src, alt }: { src: string; alt?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <img
        src={src}
        alt={alt ?? ''}
        loading="lazy"
        title="点击查看大图"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      />
      {open && <ImageLightbox src={src} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}

function MediaImage({ hash, alt }: { hash: string; alt?: string }) {
  const [state, setState] = useState<'loading' | 'missing' | string>('loading');
  useEffect(() => {
    let alive = true;
    setState('loading');
    mediaUrl(hash)
      .then((u) => alive && setState(u ?? 'missing'))
      .catch(() => alive && setState('missing'));
    return () => {
      alive = false;
    };
  }, [hash]);
  if (state === 'loading') return <span className="inline-block rounded bg-surface2 px-2 py-0.5 text-xs text-muted">图片加载中…</span>;
  if (state === 'missing') return <span className="inline-block rounded bg-bad-soft px-2 py-0.5 text-xs text-bad">图片已缺失</span>;
  return <ZoomableImage src={state} alt={alt} />;
}

const components: Components = {
  img: ({ src, alt }) => {
    const s = typeof src === 'string' ? src : '';
    if (s.startsWith('media:')) return <MediaImage hash={s.slice(6)} alt={alt} />;
    return <ZoomableImage src={s} alt={alt} />;
  },
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
      {children}
    </a>
  ),
};

/** 允许本地媒体协议 media:<sha256>，其余沿用默认安全策略 */
const urlTransform = (url: string) => (url.startsWith('media:') ? url : defaultUrlTransform(url));

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins = [rehypeKatex, rehypeHighlight];

export const RichText = memo(function RichText({ text, className, inline }: { text: string; className?: string; inline?: boolean }) {
  if (!text) return null;
  return (
    <div className={cx('rich', inline && '[&_p]:my-0 [&_p]:inline', className)}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={urlTransform}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
