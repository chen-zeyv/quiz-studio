import mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { clearStagedMedia, stageMedia } from '../db/repo';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const MAX_DOC_BYTES = 80 * 1024 * 1024; // 80 MB 防内存溢出保护

export interface ExtractedDocument {
  text: string;
  warnings: string[];
  pageCount?: number;
  imageCount?: number;
  /** 预览阶段暂存在内存的图片哈希，确认导入时再正式落盘 */
  stagedMediaHashes?: string[];
}

/** 将 mammoth 产出的 HTML 还原为适合切题引擎的 Markdown / 纯文本行（保留标题与图片） */
function htmlToMarkdownLines(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const lines: string[] = [];

  const inline = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') return '\n';
    if (tag === 'img') {
      const src = el.getAttribute('src');
      return src ? `\n![](${src})\n` : '';
    }
    const inner = Array.from(el.childNodes).map(inline).join('');
    if (tag === 'sup') return `^${inner}`;
    return inner;
  };

  const walk = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const t = (child.textContent ?? '').trim();
        if (t) lines.push(t);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        const t = inline(el).trim();
        if (t) lines.push(`${'#'.repeat(level)} ${t}`);
      } else if (tag === 'p' || tag === 'div' || tag === 'blockquote') {
        const t = inline(el).trim();
        if (t) lines.push(t);
      } else if (tag === 'ol' || tag === 'ul') {
        let idx = 1;
        for (const li of Array.from(el.children)) {
          const t = inline(li).trim();
          if (!t) continue;
          // 如果列表项本身已带题号或选项字母，保持原样；有序列表未带编号时补上编号
          if (tag === 'ol' && !/^\s*(\d+[.、．)）]|[（(]\d+[)）]|[A-HＡ-Ｈ][.、．)）:：])/.test(t)) {
            lines.push(`${idx}. ${t}`);
          } else {
            lines.push(t);
          }
          idx++;
        }
      } else if (tag === 'table') {
        for (const tr of Array.from(el.querySelectorAll('tr'))) {
          const cells = Array.from(tr.children)
            .map((td) => inline(td).replace(/\s+/g, ' ').trim())
            .filter(Boolean);
          if (cells.length) lines.push(cells.join('  '));
        }
      } else {
        walk(el);
      }
    }
  };

  walk(doc.body);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** 纯本地解析 Word (.docx)：提取文本、标题结构以及内嵌图片 */
export async function extractDocx(file: File): Promise<ExtractedDocument> {
  if (file.size > MAX_DOC_BYTES) {
    throw new Error('Word 文件超过 80 MB，建议拆分后再导入以避免浏览器内存不足');
  }
  const buf = await file.arrayBuffer();
  const warnings: string[] = [];
  const stagedMediaHashes: string[] = [];
  let imageCount = 0;

  try {
    const result = await mammoth.convertToHtml(
      { arrayBuffer: buf },
      {
        convertImage: mammoth.images.imgElement(async (image) => {
          try {
            const imgBuf = await image.readAsArrayBuffer();
            const blob = new Blob([imgBuf], { type: image.contentType || 'image/png' });
            const hash = await stageMedia(blob);
            stagedMediaHashes.push(hash);
            imageCount++;
            return { src: `media:${hash}` };
          } catch {
            return { src: '' };
          }
        }),
      },
    );

    const text = htmlToMarkdownLines(result.value);
    if (!text) warnings.push('未从 Word 文档中提取到正文内容（请确认文件未加密且不是纯截图文档）');
    return { text, warnings, imageCount, stagedMediaHashes };
  } catch (e) {
    if (stagedMediaHashes.length) clearStagedMedia(stagedMediaHashes);
    throw e;
  }
}

/** 纯本地解析 PDF (.pdf)：按坐标重建行序，检测扫描件，并确保释放 PDF.js 内存 */
export async function extractPdf(file: File): Promise<ExtractedDocument> {
  if (file.size > MAX_DOC_BYTES) {
    throw new Error('PDF 文件超过 80 MB，建议拆分后再导入以避免浏览器内存不足');
  }
  const buf = await file.arrayBuffer();
  const warnings: string[] = [];
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  try {
    const pageTexts: string[] = [];
    let totalChars = 0;

    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      try {
        const content = await page.getTextContent();
        const rawItems = content.items.filter(
          (it): it is Extract<(typeof content.items)[number], { str: string }> => 'str' in it && typeof it.str === 'string',
        );

        // 按 y 坐标分组（PDF 坐标系 y 向上增大，容差 3.5pt 视为同一行），行内按 x 升序拼接
        const rows: { y: number; items: { x: number; w: number; str: string }[] }[] = [];
        for (const it of rawItems) {
          if (!it.str) continue;
          const x = it.transform?.[4] ?? 0;
          const y = it.transform?.[5] ?? 0;
          const w = it.width ?? 0;
          let row = rows.find((r) => Math.abs(r.y - y) <= 3.5);
          if (!row) {
            row = { y, items: [] };
            rows.push(row);
          }
          row.items.push({ x, w, str: it.str });
        }
        rows.sort((a, b) => b.y - a.y);

        const lines: string[] = [];
        for (const row of rows) {
          row.items.sort((a, b) => a.x - b.x);
          let line = '';
          let prevEnd = -Infinity;
          for (const seg of row.items) {
            // 如果两段之间水平间距较大，补空格（有助于区分同一行的 A. ... B. ...）
            if (prevEnd > -Infinity && seg.x - prevEnd > 6 && !line.endsWith(' ') && !seg.str.startsWith(' ')) {
              line += ' ';
            }
            line += seg.str;
            prevEnd = seg.x + seg.w;
          }
          const trimmed = line.trim();
          if (!trimmed) continue;
          // 过滤 PDF 页眉/页脚常见的独立页码行（如 "- 2 -", "第 3 页", "3 / 20"），防止跨页题目被页码打断
          if (
            /^[-—–·•\s]*\d{1,4}[-—–·•\s]*$/.test(trimmed) ||
            /^第\s*\d{1,4}\s*页(?:\s*[/／共]\s*\d{1,4}\s*页?)?$/.test(trimmed) ||
            /^\d{1,4}\s*[/／]\s*\d{1,4}$/.test(trimmed)
          ) {
            continue;
          }
          lines.push(trimmed);
        }

        const pageText = lines.join('\n');
        totalChars += pageText.replace(/\s+/g, '').length;
        if (pageText) pageTexts.push(pageText);
      } finally {
        page.cleanup();
      }
    }

    const text = pageTexts.join('\n\n').trim();
    if (pdf.numPages > 0 && totalChars < pdf.numPages * 15) {
      warnings.push(`该 PDF 共 ${pdf.numPages} 页，仅提取到 ${totalChars} 字，可能是扫描图片版 PDF（需先 OCR 转 Word/文本后再导入）`);
    }
    return { text, warnings, pageCount: pdf.numPages };
  } finally {
    await loadingTask.destroy();
  }
}
