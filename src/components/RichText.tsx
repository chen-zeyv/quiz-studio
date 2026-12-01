import { memo, useEffect, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { X } from 'lucide-react';
import { mediaUrl } from '../db/repo';
import { cx } from './ui';

function ImageLightbox({ src, alt, onClose }: { src: string; alt?: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div
      className="no-print animate-modal-in pt-safe pb-safe fixed inset-0 z-[80] flex items-center justify-center bg-black/88 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <button
        type="button"
        aria-label="关闭预览"
        onClick={onClose}
        className="pt-safe fixed right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
      >
        <X size={20} />
      </button>
      <img
        src={src}
        alt={alt ?? ''}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[86dvh] max-w-[94vw] rounded-xl border border-white/15 object-contain shadow-2xl"
      />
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
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    mediaUrl(hash).then((u) => alive && setSrc(u));
    return () => {
      alive = false;
    };
  }, [hash]);
  if (!src) return <span className="inline-block rounded bg-surface2 px-2 py-0.5 text-xs text-muted">图片加载中…</span>;
  return <ZoomableImage src={src} alt={alt} />;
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
