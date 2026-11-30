import { memo, useEffect, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { mediaUrl } from '../db/repo';
import { cx } from './ui';

function MediaImage({ hash, alt }: { hash: string; alt?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    mediaUrl(hash).then((u) => alive && setSrc(u));
    return () => {
      alive = false;
    };
  }, [hash]);
  if (!src) return <span className="text-xs text-muted">[图片加载中或缺失]</span>;
  return <img src={src} alt={alt ?? ''} />;
}

const components: Components = {
  img: ({ src, alt }) => {
    const s = typeof src === 'string' ? src : '';
    if (s.startsWith('media:')) return <MediaImage hash={s.slice(6)} alt={alt} />;
    return <img src={s} alt={alt ?? ''} loading="lazy" />;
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
