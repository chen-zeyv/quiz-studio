import type { Paper, Question, QuestionType, SourceFile } from '../db/types';
import type { ParsedQuestion } from '../core/textParser';
import { extractKnowledgeTags } from '../core/analysis';
import { now, uid } from '../core/id';
import { shouldLockOrder } from '../core/shuffle';
import { db } from '../db/schema';
import { commitStagedMedia, ensureChapterPath, savePaper } from '../db/repo';

const MEDIA_REF_RE = /media:([0-9a-f]{64})/g;

export interface ImportReport {
  added: number;
  updated: number;
  skipped: number;
  warnings: string[];
  sourceFileId?: string;
  paperId?: string | null;
}

/**
 * 题目去重指纹：规范化题型 + 题干 + 排序后的选项（材料题同时纳入子题指纹）。
 * 必须包含选项/子题，避免“下列哪一句表述是错误的（）”或“阅读以下材料，回答问题”被误杀。
 */
export function questionFingerprint(
  type: QuestionType,
  stem: string,
  options: string[] = [],
  childFingerprints: string[] = [],
): string {
  const normStem = stem.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  if (type === 'single' || type === 'multiple') {
    const normOpts = options
      .map((o) => o.normalize('NFKC').replace(/\s+/g, '').toLowerCase())
      .filter(Boolean)
      .sort()
      .join('|');
    return `${type}::${normStem}||${normOpts}`;
  }
  if (type === 'material' && childFingerprints.length > 0) {
    return `${type}::${normStem}##${childFingerprints.join(';;')}`;
  }
  return `${type}::${normStem}`;
}

/** 规整 Word/PDF 中常见的超长空白括号（如 “（               ）” → “（　　）”） */
function normalizeStemSpaces(stem: string): string {
  return stem.replace(/[（(]\s{3,}[)）]/g, '（　　）');
}

/** ParsedQuestion → Question（含章节路径解析、选项 id 化、答案映射、乱序锁定、考点自动打标、来源文件追踪） */
function toQuestions(
  p: ParsedQuestion,
  bankId: string,
  chapterId: string | null,
  parentId: string | null,
  sourceFileId: string | null,
  extraTags: string[],
  autoTagFromAnalysis: boolean,
  t: number,
): Question[] {
  const options = p.options.map((text) => ({ id: uid(), text }));
  let answer = p.answer;
  if (p.type === 'single' || p.type === 'multiple') {
    answer = p.answer.map((i) => options[Number(i)]?.id).filter((x): x is string => !!x);
  }
  const derivedTags = autoTagFromAnalysis ? extractKnowledgeTags(p.analysis) : [];
  const q: Question = {
    id: uid(),
    bankId,
    chapterId,
    parentId,
    sourceFileId,
    type: p.type,
    stem: normalizeStemSpaces(p.stem),
    options,
    answer,
    analysis: p.analysis,
    tags: Array.from(new Set([...p.tags, ...derivedTags, ...extraTags])),
    difficulty: p.difficulty,
    allowShuffle: !shouldLockOrder(options),
    version: 1,
    createdAt: t,
    updatedAt: t,
  };
  const children = p.children.flatMap((c, i) =>
    toQuestions(c, bankId, chapterId, q.id, sourceFileId, extraTags, autoTagFromAnalysis, t + i + 1),
  );
  return [q, ...children];
}

export interface ImportParsedOptions {
  /** 当题目没有章节路径时放入此章节 */
  defaultChapterId?: string | null;
  /** 为所有题目统一添加一级根章节（例如按文件名自动建章节） */
  rootChapterName?: string;
  /** 去掉路径的第一级（Markdown 一级标题常为试卷名） */
  dropFirstHeading?: boolean;
  extraTags?: string[];
  /** 自动将解析中的【考点】提取为题目标签（默认开启） */
  autoTagFromAnalysis?: boolean;
  /** 自动跳过题库中已存在的重复题（按题型 + 题干 + 选项指纹去重；生成套卷时自动复用已有题 ID） */
  dedupe?: boolean;
  /** 记录来源文件元数据（支持单题库多文件管理） */
  sourceFile?: { name: string; format: string; size: number };
  /** 自动把本次导入的题目组成一份真题套卷 */
  createPaper?: { name: string; durationMin?: number; scorePerQuestion?: number };
}

export async function importParsed(bankId: string, items: ParsedQuestion[], opts: ImportParsedOptions = {}): Promise<ImportReport> {
  const cache = new Map<string, string>();
  const out: Question[] = [];
  const paperQuestionIds: string[] = [];
  let skipped = 0;
  let t = now();
  const sourceFileId = opts.sourceFile ? uid() : null;
  let rootChapterId: string | null = null;
  const autoTag = opts.autoTagFromAnalysis ?? true;

  /** 指纹 → 已有顶层题目及子题 ID 列表（用于去重时仍可完整复用进真题套卷） */
  const existingByFp = new Map<string, string[]>();
  if (opts.dedupe) {
    const existing = await db.questions.where('bankId').equals(bankId).toArray();
    const childrenByParent = new Map<string, Question[]>();
    for (const q of existing) {
      if (q.parentId) {
        const arr = childrenByParent.get(q.parentId);
        if (arr) arr.push(q);
        else childrenByParent.set(q.parentId, [q]);
      }
    }
    for (const q of existing) {
      if (q.parentId) continue;
      const sortedChildren = q.type === 'material' ? (childrenByParent.get(q.id) ?? []).sort((a, b) => a.createdAt - b.createdAt) : [];
      const childFps = sortedChildren.map((c) => questionFingerprint(c.type, c.stem, c.options.map((o) => o.text)));
      const fp = questionFingerprint(q.type, q.stem, q.options.map((o) => o.text), childFps);
      const ids = q.type === 'material' ? sortedChildren.map((c) => c.id) : [q.id];
      if (!existingByFp.has(fp)) existingByFp.set(fp, ids);
    }
  }

  if (opts.rootChapterName?.trim()) {
    rootChapterId = await ensureChapterPath(bankId, [opts.rootChapterName.trim()], cache);
  }

  for (const p of items) {
    const pChildFps = p.type === 'material' ? p.children.map((c) => questionFingerprint(c.type, c.stem, c.options)) : [];
    const pFp = opts.dedupe ? questionFingerprint(p.type, p.stem, p.options, pChildFps) : '';
    if (opts.dedupe) {
      const reusedIds = existingByFp.get(pFp);
      if (reusedIds) {
        skipped += p.type === 'material' ? Math.max(1, p.children.length) : 1;
        paperQuestionIds.push(...reusedIds);
        continue;
      }
    }
    const rawPath = opts.dropFirstHeading ? p.chapterPath.slice(1) : p.chapterPath;
    const fullPath = opts.rootChapterName?.trim() ? [opts.rootChapterName.trim(), ...rawPath] : rawPath;
    const chapterId = fullPath.length ? await ensureChapterPath(bankId, fullPath, cache) : (opts.defaultChapterId ?? null);
    const qs = toQuestions(p, bankId, chapterId, null, sourceFileId, opts.extraTags ?? [], autoTag, t);
    t += qs.length + 1; // 保持导入顺序 = 顺序刷题顺序
    out.push(...qs);
    const unitIds = qs.filter((q) => q.type !== 'material').map((q) => q.id);
    paperQuestionIds.push(...unitIds);
    if (opts.dedupe) {
      existingByFp.set(pFp, unitIds);
    }
  }
  if (out.length) {
    const usedMedia = new Set<string>();
    for (const q of out) {
      const joined = [q.stem, q.analysis, ...q.options.map((o) => o.text), ...q.answer].join('\n');
      for (const m of joined.matchAll(MEDIA_REF_RE)) usedMedia.add(m[1]);
    }
    if (usedMedia.size) await commitStagedMedia(usedMedia);
    await db.questions.bulkAdd(out);
    await db.banks.update(bankId, { updatedAt: now() });
  }

  const answerableIds = out.filter((q) => q.type !== 'material').map((q) => q.id);
  const uniquePaperIds = Array.from(new Set(paperQuestionIds));
  let paperId: string | null = null;
  if (opts.createPaper && uniquePaperIds.length > 0) {
    paperId = uid();
    const score = opts.createPaper.scorePerQuestion ?? 1;
    const paper: Paper = {
      id: paperId,
      bankId,
      name: opts.createPaper.name,
      items: uniquePaperIds.map((questionId) => ({ questionId, score })),
      durationMin: opts.createPaper.durationMin ?? 60,
      grading: null,
      createdAt: now(),
      updatedAt: now(),
    };
    await savePaper(paper);
  }

  if (sourceFileId && opts.sourceFile && (out.length > 0 || paperId)) {
    const sf: SourceFile = {
      id: sourceFileId,
      bankId,
      name: opts.sourceFile.name,
      format: opts.sourceFile.format,
      size: opts.sourceFile.size,
      questionCount: answerableIds.length,
      chapterId: rootChapterId,
      paperId,
      importedAt: now(),
      updatedAt: now(),
    };
    await db.sourceFiles.put(sf);
  }

  const warnings: string[] = [];
  const walk = (list: ParsedQuestion[]) =>
    list.forEach((it) => {
      it.warnings.forEach((w) => warnings.push(`${it.line ? `第 ${it.line} 行` : '题目'}「${it.stem.slice(0, 18)}」：${w}`));
      walk(it.children);
    });
  walk(items);
  return { added: answerableIds.length, updated: 0, skipped, warnings, sourceFileId: sourceFileId ?? undefined, paperId };
}
