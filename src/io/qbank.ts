import JSZip from 'jszip';
import { db } from '../db/schema';
import {
  QUESTION_TYPE_LABEL,
  type Attempt,
  type Bank,
  type Chapter,
  type MediaItem,
  type Paper,
  type Question,
  type QuestionStat,
  type Session,
  type SourceFile,
  type Tombstone,
} from '../db/types';
import { appendMissing, mergeByUpdatedAt, mergeQuestionStats, mergeTombstones } from '../core/merge';
import { rebuildStats } from '../db/repo';
import { parsedFromFields, type ParsedQuestion } from '../core/textParser';
import { parseAnalysisSections } from '../core/analysis';
import { letterOf } from '../core/shuffle';
import { chapterPathName } from '../components/chapterUtils';

export const QBANK_FORMAT = 'qbank';
export const QBANK_VERSION = 1;

const MAX_ZIP_ENTRIES = 5000;
const MAX_DATA_JSON_CHARS = 50 * 1024 * 1024;
const VALID_SHA256 = /^[0-9a-f]{64}$/;

export interface QBankData {
  format: typeof QBANK_FORMAT;
  version: number;
  exportedAt: number;
  banks: Bank[];
  chapters: Chapter[];
  questions: Question[];
  papers: Paper[];
  attempts: Attempt[];
  stats: QuestionStat[];
  sessions: Session[];
  sourceFiles?: SourceFile[];
  tombstones?: Tombstone[];
  media: { hash: string; mime: string }[];
}

const MEDIA_REF = /media:([0-9a-f]{64})/g;

function referencedMedia(questions: Question[]): Set<string> {
  const set = new Set<string>();
  for (const q of questions) {
    const text = [q.stem, q.analysis, ...q.options.map((o) => o.text), ...q.answer].join('\n');
    for (const m of text.matchAll(MEDIA_REF)) set.add(m[1]);
  }
  return set;
}

function isValidRecord(item: unknown, requiredKeys: string[]): item is Record<string, unknown> {
  if (!item || typeof item !== 'object') return false;
  const r = item as Record<string, unknown>;
  return requiredKeys.every((k) => typeof r[k] === 'string' && (r[k] as string).length > 0);
}

export async function collectData(bankIds: string[], includeProgress = true): Promise<{ data: QBankData; media: MediaItem[] }> {
  const banks = (await db.banks.bulkGet(bankIds)).filter((b): b is Bank => !!b);
  const ids = banks.map((b) => b.id);
  const [chapters, questions, papers, sourceFiles, tombstones] = await Promise.all([
    db.chapters.where('bankId').anyOf(ids).toArray(),
    db.questions.where('bankId').anyOf(ids).toArray(),
    db.papers.where('bankId').anyOf(ids).toArray(),
    db.sourceFiles.where('bankId').anyOf(ids).toArray(),
    db.tombstones.toArray(),
  ]);
  const [attempts, stats, sessions] = includeProgress
    ? await Promise.all([
        db.attempts.where('bankId').anyOf(ids).toArray(),
        db.stats.where('bankId').anyOf(ids).toArray(),
        db.sessions.where('bankId').anyOf(ids).toArray(),
      ])
    : [[], [], []];
  const hashes = Array.from(referencedMedia(questions));
  const media = (await db.media.bulkGet(hashes)).filter((m): m is MediaItem => !!m);
  return {
    data: {
      format: QBANK_FORMAT,
      version: QBANK_VERSION,
      exportedAt: Date.now(),
      banks,
      chapters,
      questions,
      papers,
      attempts,
      stats,
      sessions,
      sourceFiles,
      tombstones,
      media: media.map((m) => ({ hash: m.hash, mime: m.mime })),
    },
    media,
  };
}

export async function exportQBankZip(bankIds: string[], includeProgress = true): Promise<Blob> {
  const { data, media } = await collectData(bankIds, includeProgress);
  const zip = new JSZip();
  zip.file(
    'manifest.json',
    JSON.stringify({ format: data.format, version: data.version, exportedAt: data.exportedAt, banks: data.banks.map((b) => b.name) }, null, 2),
  );
  zip.file('data.json', JSON.stringify(data));
  const folder = zip.folder('media')!;
  for (const m of media) folder.file(m.hash, m.blob);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export async function exportJson(bankIds: string[], includeProgress = true): Promise<Blob> {
  const { data } = await collectData(bankIds, includeProgress);
  return new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
}

/** 将文本中的 media:<hash> 引用内嵌为 Base64 Data URL，供外部 Markdown 编辑器直接显示图片 */
export async function inlineMediaMarkdown(text: string): Promise<string> {
  const hashes = Array.from(new Set(Array.from(text.matchAll(MEDIA_REF), (m) => m[1])));
  if (!hashes.length) return text;
  const media = (await db.media.bulkGet(hashes)).filter((m): m is MediaItem => !!m);
  const dataUrls = new Map<string, string>();
  await Promise.all(
    media.map(async (m) => {
      try {
        const b64 = await blobToBase64(m.blob);
        dataUrls.set(m.hash, `data:${m.mime || 'image/png'};base64,${b64}`);
      } catch {
        // 转换失败保留原引用
      }
    }),
  );
  return text.replace(MEDIA_REF, (raw, hash: string) => dataUrls.get(hash) ?? raw);
}

/** 导出为可读且可重新导入的 Markdown 题库文本（内嵌图片为 Base64 Data URL，外部阅读器可直接看图） */
export async function exportMarkdown(bankIds: string[]): Promise<Blob> {
  const { data, media } = await collectData(bankIds, false);
  const dataUrls = new Map<string, string>();
  await Promise.all(
    media.map(async (m) => {
      try {
        const b64 = await blobToBase64(m.blob);
        dataUrls.set(m.hash, `data:${m.mime || 'image/png'};base64,${b64}`);
      } catch {
        // 转换失败时保留原引用
      }
    }),
  );
  const inlineMedia = (s: string) => s.replace(MEDIA_REF, (raw, hash: string) => dataUrls.get(hash) ?? raw);
  const lines: string[] = [];

  for (const bank of data.banks) {
    lines.push(`# ${bank.name}`, '');
    const chapters = data.chapters.filter((c) => c.bankId === bank.id);
    const qs = data.questions.filter((q) => q.bankId === bank.id);
    const qmap = new Map(qs.map((q) => [q.id, q]));

    const topQs = qs.filter((q) => !q.parentId).sort((a, b) => a.createdAt - b.createdAt);
    const byChapter = new Map<string, Question[]>();
    for (const q of topQs) {
      const chap = chapterPathName(chapters, q.chapterId);
      const arr = byChapter.get(chap);
      if (arr) arr.push(q);
      else byChapter.set(chap, [q]);
    }

    let num = 0;
    const formatOne = (q: Question, prefix: string) => {
      const typeTag = QUESTION_TYPE_LABEL[q.type].replace(/题$/, '');
      lines.push(`${prefix}[${typeTag}] ${inlineMedia(q.stem)}`);
      if (q.type === 'single' || q.type === 'multiple') {
        q.options.forEach((o, i) => lines.push(`${letterOf(i)}. ${inlineMedia(o.text)}`));
        const ansLetters = q.options
          .map((o, i) => (q.answer.includes(o.id) ? letterOf(i) : null))
          .filter(Boolean)
          .join('');
        if (ansLetters) lines.push(`答案：${ansLetters}`);
      } else if (q.type === 'judge') {
        if (q.answer[0]) lines.push(`答案：${q.answer[0] === 'true' ? '对' : '错'}`);
      } else if (q.type === 'fill') {
        if (q.answer.length) lines.push(`答案：${q.answer.join('；')}`);
      } else if (q.type === 'subjective') {
        if (q.answer[0]) lines.push(`答案：${inlineMedia(q.answer[0])}`);
      }
      if (q.analysis.trim()) lines.push(`解析：${inlineMedia(q.analysis.trim())}`);
      if (q.tags.length) lines.push(`标签：${q.tags.join(', ')}`);
      if (q.difficulty !== 3) lines.push(`难度：${q.difficulty}`);
    };

    for (const [chap, list] of byChapter) {
      if (chap && chap !== '未分类') lines.push(`## ${chap}`, '');
      for (const q of list) {
        num++;
        formatOne(q, `${num}. `);
        if (q.type === 'material') {
          const children = qs
            .filter((c) => c.parentId === q.id && qmap.has(c.id))
            .sort((a, b) => a.createdAt - b.createdAt);
          children.forEach((c, idx) => {
            lines.push('');
            formatOne(c, `(${idx + 1}) `);
          });
        }
        lines.push('');
      }
    }
  }

  return new Blob([lines.join('\n').trim() + '\n'], { type: 'text/markdown;charset=utf-8' });
}

/** 导出考前「口诀与易错点速背清单」（Markdown，可直接阅读或打印） */
export async function exportCramSheetMarkdown(bankId: string): Promise<Blob> {
  const { data } = await collectData([bankId], false);
  const bank = data.banks[0];
  if (!bank) throw new Error('题库不存在');
  const chapters = data.chapters;
  const qs = data.questions.filter((q) => q.type !== 'material').sort((a, b) => a.createdAt - b.createdAt);

  const lines: string[] = [
    `# ${bank.name} · 考前口诀与易错点速背清单`,
    '',
    `> 共 ${qs.length} 题 · 导出时间：${new Date().toLocaleString()}`,
    '',
  ];

  const byChapter = new Map<string, Question[]>();
  for (const q of qs) {
    const chap = chapterPathName(chapters, q.chapterId);
    const arr = byChapter.get(chap);
    if (arr) arr.push(q);
    else byChapter.set(chap, [q]);
  }

  let num = 0;
  for (const [chap, list] of byChapter) {
    if (chap && chap !== '未分类') lines.push(`## ${chap}`, '');
    for (const q of list) {
      num++;
      const parsed = parseAnalysisSections(q.analysis);
      const term = parsed.sections.find((s) => s.kind === 'term')?.text;
      const mnemonic = parsed.sections.find((s) => s.kind === 'mnemonic')?.text;
      const pitfall = parsed.sections.find((s) => s.kind === 'pitfall')?.text;
      let ansText = '';
      if (q.type === 'single' || q.type === 'multiple') {
        ansText = q.options
          .map((o, i) => (q.answer.includes(o.id) ? `${letterOf(i)}. ${o.text}` : null))
          .filter(Boolean)
          .join('；');
      } else if (q.type === 'judge') {
        ansText = q.answer[0] === 'true' ? '正确 √' : q.answer[0] === 'false' ? '错误 ×' : '';
      } else if (q.type === 'fill') {
        ansText = q.answer.join('；');
      } else if (q.type === 'subjective') {
        ansText = q.answer[0] ?? '';
      }

      const stemShort = q.stem.replace(/\s+/g, ' ').trim();
      lines.push(`### ${num}. ${stemShort}`);
      if (ansText) lines.push(`- **答案**：${ansText}`);
      if (term) lines.push(`- **考点**：${term}`);
      if (mnemonic) lines.push(`- **口诀**：${mnemonic}`);
      if (pitfall) lines.push(`- **易错点**：${pitfall}`);
      if (!term && !mnemonic && !pitfall && parsed.body) lines.push(`- **要点**：${parsed.body.replace(/\s+/g, ' ').slice(0, 140)}`);
      lines.push('');
    }
  }

  const md = await inlineMediaMarkdown(lines.join('\n').trim() + '\n');
  return new Blob([md], { type: 'text/markdown;charset=utf-8' });
}

export interface MergeReport {
  banks: number;
  questionsAdded: number;
  questionsUpdated: number;
  attemptsAdded: number;
  mediaAdded: number;
}

/** 增量合并导入（§9-1）：同 id 取更新者；作答日志按 id 去重追加；带基础结构校验；最后重算统计 */
export async function mergeData(data: QBankData, mediaFiles: Map<string, Blob> = new Map()): Promise<MergeReport> {
  if (!data || typeof data !== 'object' || data.format !== QBANK_FORMAT) throw new Error('不是有效的 qbank 数据文件');
  if (typeof data.version !== 'number' || !Number.isInteger(data.version) || data.version < 1) {
    throw new Error('数据文件版本号无效');
  }
  if (data.version > QBANK_VERSION) throw new Error('数据文件版本过新，请升级软件后再导入');

  const validBanks = (Array.isArray(data.banks) ? data.banks : []).filter((b) => isValidRecord(b, ['id', 'name']));
  const validChapters = (Array.isArray(data.chapters) ? data.chapters : []).filter((c) => isValidRecord(c, ['id', 'bankId', 'name']));
  const validQuestions = (Array.isArray(data.questions) ? data.questions : []).filter((q) => isValidRecord(q, ['id', 'bankId', 'type']));
  const validPapers = (Array.isArray(data.papers) ? data.papers : []).filter((p) => isValidRecord(p, ['id', 'bankId', 'name']));
  const validSourceFiles = (Array.isArray(data.sourceFiles) ? data.sourceFiles : []).filter((f) => isValidRecord(f, ['id', 'bankId', 'name']));
  const validSessions = (Array.isArray(data.sessions) ? data.sessions : []).filter((s) => isValidRecord(s, ['id', 'bankId']));
  const validAttempts = (Array.isArray(data.attempts) ? data.attempts : []).filter((a) => isValidRecord(a, ['id', 'questionId', 'bankId']));
  const validStats = (Array.isArray(data.stats) ? data.stats : []).filter((s) => isValidRecord(s, ['questionId', 'bankId']));
  const validMedia = (Array.isArray(data.media) ? data.media : []).filter((m) => isValidRecord(m, ['hash']) && VALID_SHA256.test(m.hash));
  const validTombstones = (Array.isArray(data.tombstones) ? data.tombstones : []).filter(
    (t): t is Tombstone => isValidRecord(t, ['id', 'entity']) && typeof (t as unknown as { deletedAt?: unknown }).deletedAt === 'number',
  );

  const report: MergeReport = { banks: 0, questionsAdded: 0, questionsUpdated: 0, attemptsAdded: 0, mediaAdded: 0 };
  const touchedQuestions = new Set<string>();

  await db.transaction(
    'rw',
    [db.banks, db.chapters, db.questions, db.papers, db.attempts, db.stats, db.sessions, db.media, db.sourceFiles, db.tombstones],
    async () => {
      const existingTombs = new Map((await db.tombstones.toArray()).map((t) => [t.id, t]));
      const tombRes = mergeTombstones(existingTombs, validTombstones);
      if (tombRes.toPut.length) await db.tombstones.bulkPut(tombRes.toPut);
      const tombs = tombRes.merged;

      const mapOf = async <T,>(
        table: { bulkGet(keys: string[]): Promise<(T | undefined)[]> },
        items: T[],
        key: (t: T) => string,
        extraKeys: string[] = [],
      ) => {
        const allKeys = Array.from(new Set([...items.map(key), ...extraKeys]));
        if (!allKeys.length) return new Map<string, T>();
        const got = await table.bulkGet(allKeys);
        const m = new Map<string, T>();
        got.forEach((g) => g && m.set(key(g), g));
        return m;
      };
      const tombIdsOf = (entity: Tombstone['entity']) =>
        Array.from(tombs.values())
          .filter((t) => t.entity === entity)
          .map((t) => t.id);

      const banks = mergeByUpdatedAt(await mapOf(db.banks, validBanks, (b) => b.id, tombIdsOf('bank')), validBanks, (b) => b.id, tombs);
      if (banks.toPut.length) await db.banks.bulkPut(banks.toPut);
      if (banks.toDeleteLocal.length) await db.banks.bulkDelete(banks.toDeleteLocal);
      report.banks = validBanks.length;

      const chapters = mergeByUpdatedAt(await mapOf(db.chapters, validChapters, (c) => c.id, tombIdsOf('chapter')), validChapters, (c) => c.id, tombs);
      if (chapters.toPut.length) await db.chapters.bulkPut(chapters.toPut);
      if (chapters.toDeleteLocal.length) await db.chapters.bulkDelete(chapters.toDeleteLocal);

      const questions = mergeByUpdatedAt(await mapOf(db.questions, validQuestions, (q) => q.id, tombIdsOf('question')), validQuestions, (q) => q.id, tombs);
      if (questions.toPut.length) await db.questions.bulkPut(questions.toPut);
      if (questions.toDeleteLocal.length) {
        await db.questions.bulkDelete(questions.toDeleteLocal);
        await db.stats.bulkDelete(questions.toDeleteLocal);
        await db.attempts.where('questionId').anyOf(questions.toDeleteLocal).delete();
      }
      report.questionsAdded = questions.added;
      report.questionsUpdated = questions.updated;

      const papers = mergeByUpdatedAt(await mapOf(db.papers, validPapers, (p) => p.id, tombIdsOf('paper')), validPapers, (p) => p.id, tombs);
      if (papers.toPut.length) await db.papers.bulkPut(papers.toPut);
      if (papers.toDeleteLocal.length) await db.papers.bulkDelete(papers.toDeleteLocal);

      const sfTombIds = tombIdsOf('sourceFile');
      if (validSourceFiles.length || sfTombIds.length) {
        const sfs = mergeByUpdatedAt(await mapOf(db.sourceFiles, validSourceFiles, (f) => f.id, sfTombIds), validSourceFiles, (f) => f.id, tombs);
        if (sfs.toPut.length) await db.sourceFiles.bulkPut(sfs.toPut);
        if (sfs.toDeleteLocal.length) await db.sourceFiles.bulkDelete(sfs.toDeleteLocal);
      }

      const sessions = mergeByUpdatedAt(await mapOf(db.sessions, validSessions, (s) => s.id, tombIdsOf('session')), validSessions, (s) => s.id, tombs);
      if (sessions.toPut.length) await db.sessions.bulkPut(sessions.toPut);
      if (sessions.toDeleteLocal.length) await db.sessions.bulkDelete(sessions.toDeleteLocal);

      const deletedQSet = new Set(questions.toDeleteLocal);
      const liveAttempts = validAttempts.filter((a) => !deletedQSet.has(a.questionId) && !tombs.has(a.questionId));
      const existingAttemptIds = new Set(
        (await db.attempts.bulkGet(liveAttempts.map((a) => a.id))).filter((a): a is Attempt => !!a).map((a) => a.id),
      );
      const newAttempts = appendMissing(existingAttemptIds, liveAttempts, (a) => a.id);
      if (newAttempts.length) await db.attempts.bulkAdd(newAttempts);
      report.attemptsAdded = newAttempts.length;
      newAttempts.forEach((a) => touchedQuestions.add(a.questionId));

      // 星标 / 笔记 / 移出错题本按字段级时间戳安全合并，普通刷题不会覆盖用户笔记与星标
      const liveStats = validStats.filter((s) => !deletedQSet.has(s.questionId) && !tombs.has(s.questionId));
      const stats = mergeQuestionStats(await mapOf(db.stats, liveStats, (s) => s.questionId), liveStats);
      if (stats.toPut.length) await db.stats.bulkPut(stats.toPut);
      stats.touchedIds.forEach((qid) => touchedQuestions.add(qid));

      for (const m of validMedia) {
        const blob = mediaFiles.get(m.hash);
        if (!blob || (await db.media.get(m.hash))) continue;
        await db.media.put({ hash: m.hash, mime: m.mime || 'application/octet-stream', blob: new Blob([blob], { type: m.mime }), createdAt: Date.now() });
        report.mediaAdded++;
      }
    },
  );

  await rebuildStats(Array.from(touchedQuestions));
  return report;
}

export async function importQBankZip(file: Blob): Promise<MergeReport> {
  const zip = await JSZip.loadAsync(file);
  const allEntries = Object.keys(zip.files);
  if (allEntries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`压缩包条目过多（超过 ${MAX_ZIP_ENTRIES} 个），已拒绝导入`);
  }
  const dataFile = zip.file('data.json');
  if (!dataFile) throw new Error('压缩包中缺少 data.json');
  const rawJson = await dataFile.async('string');
  if (rawJson.length > MAX_DATA_JSON_CHARS) {
    throw new Error('data.json 体积超过 50 MB 上限，已拒绝导入');
  }
  let data: QBankData;
  try {
    data = JSON.parse(rawJson) as QBankData;
  } catch {
    throw new Error('data.json 格式损坏，无法解析');
  }
  const media = new Map<string, Blob>();
  const entries = zip.folder('media');
  if (entries) {
    const tasks: Promise<void>[] = [];
    entries.forEach((path, entry) => {
      // 仅接受合法 SHA-256 哈希文件，防止路径遍历或异常文件混入
      if (!entry.dir && VALID_SHA256.test(path)) {
        tasks.push(entry.async('blob').then((b) => void media.set(path, b)));
      }
    });
    await Promise.all(tasks);
  }
  return mergeData(data, media);
}

/**
 * 简易 JSON 题目数组：
 * [{ "type": "单选", "stem": "...", "options": ["..",".."], "answer": "B", "analysis": "", "chapter": "第一章/第一节", "tags": ["a"], "difficulty": 2 }]
 */
export function simpleJsonToParsed(list: unknown[]): ParsedQuestion[] {
  return list.map((raw, i) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const answer = Array.isArray(r.answer) ? (r.answer as unknown[]).join('；') : String(r.answer ?? '');
    return parsedFromFields({
      type: String(r.type ?? ''),
      stem: String(r.stem ?? r.question ?? r['题干'] ?? ''),
      options: Array.isArray(r.options) ? (r.options as unknown[]).map(String) : [],
      answer,
      analysis: String(r.analysis ?? r['解析'] ?? ''),
      tags: Array.isArray(r.tags) ? (r.tags as unknown[]).join(',') : String(r.tags ?? ''),
      difficulty: (r.difficulty as number) ?? 3,
      chapterPath: String(r.chapter ?? '')
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean),
      line: i + 1,
    });
  });
}

interface CapFilesystemPlugin {
  writeFile(opts: { path: string; data: string; directory: string; recursive?: boolean }): Promise<{ uri: string }>;
  mkdir?(opts: { path: string; directory: string; recursive?: boolean }): Promise<unknown>;
  copy?(opts: { from: string; directory: string; to: string; toDirectory: string }): Promise<{ uri: string }>;
}
interface CapSharePlugin {
  share(opts: { title?: string; text?: string; url?: string; files?: string[]; dialogTitle?: string }): Promise<unknown>;
}
interface CapBridge {
  isNativePlatform?: () => boolean;
  Plugins?: { Filesystem?: CapFilesystemPlugin; Share?: CapSharePlugin };
  nativePromise?: <T = unknown>(pluginName: string, methodName: string, options?: Record<string, unknown>) => Promise<T>;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

async function capWriteFile(cap: CapBridge, opts: { path: string; data: string; directory: string; recursive?: boolean }): Promise<{ uri: string }> {
  if (cap.Plugins?.Filesystem?.writeFile) {
    return cap.Plugins.Filesystem.writeFile(opts);
  }
  if (cap.nativePromise) {
    return cap.nativePromise<{ uri: string }>('Filesystem', 'writeFile', opts);
  }
  throw new Error('未检测到原生文件系统插件');
}

async function capCopyToDocuments(cap: CapBridge, cachePath: string, docsPath: string): Promise<{ uri: string }> {
  const mkdirOpts = { path: 'QuizStudio', directory: 'DOCUMENTS', recursive: true };
  try {
    if (cap.Plugins?.Filesystem?.mkdir) await cap.Plugins.Filesystem.mkdir(mkdirOpts);
    else if (cap.nativePromise) await cap.nativePromise('Filesystem', 'mkdir', mkdirOpts);
  } catch {
    // 目录已存在时忽略
  }
  const copyOpts = { from: cachePath, directory: 'CACHE', to: docsPath, toDirectory: 'DOCUMENTS' };
  if (cap.Plugins?.Filesystem?.copy) return cap.Plugins.Filesystem.copy(copyOpts);
  if (cap.nativePromise) return cap.nativePromise<{ uri: string }>('Filesystem', 'copy', copyOpts);
  throw new Error('NO_COPY');
}

async function capShareFile(cap: CapBridge, safeName: string, uri: string): Promise<boolean> {
  const invoke = async (opts: { title?: string; url?: string; files?: string[]; dialogTitle?: string }) => {
    if (cap.Plugins?.Share?.share) return cap.Plugins.Share.share(opts);
    if (cap.nativePromise) return cap.nativePromise('Share', 'share', opts);
    throw new Error('NO_SHARE');
  };
  // Capacitor 7 Android 优先使用 files 数组分享本地文件，失败再回退 url
  try {
    await invoke({ title: safeName, files: [uri], dialogTitle: '保存或分享导出文件' });
    return true;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e ?? '');
    if (/cancel/i.test(msg)) return true; // 用户主动关闭分享面板
    try {
      await invoke({ title: safeName, url: uri, dialogTitle: '保存或分享导出文件' });
      return true;
    } catch (e2) {
      const msg2 = String((e2 as Error)?.message ?? e2 ?? '');
      if (/cancel/i.test(msg2)) return true;
      return false;
    }
  }
}

/**
 * 跨平台保存/导出文件：
 * - Android / iOS Capacitor 原生壳：仅过桥一次写入 CACHE，再在原生侧 copy 到 Documents/QuizStudio/（避免大包双份 Base64 OOM），最后弹系统分享/保存面板
 * - 手机浏览器 / PWA：优先调用系统 Web Share 文件分享，不支持则回退标准下载
 * - 桌面端浏览器 / Windows：触发标准下载到系统「下载」文件夹
 */
export async function downloadBlob(blob: Blob, filename: string): Promise<string> {
  const safeName = filename.replace(/[\\/:*?"<>|]/g, '_');
  const cap = (window as unknown as { Capacitor?: CapBridge }).Capacitor;
  const isNative = !!(cap && (cap.isNativePlatform?.() || cap.Plugins?.Filesystem));

  if (isNative && cap) {
    const base64 = await blobToBase64(blob);
    let cacheUri = '';
    let docsUri = '';
    let savedToDocs = false;
    let lastErr = '';

    // 1) 仅传一次 Base64 写入 CACHE（无需存储权限，且默认受 Android FileProvider 授权可分享）
    try {
      const res = await capWriteFile(cap, {
        path: safeName,
        data: base64,
        directory: 'CACHE',
        recursive: true,
      });
      cacheUri = res.uri;
    } catch (e) {
      lastErr = String((e as Error)?.message ?? e ?? '');
    }

    // 2) 优先在原生侧从 CACHE 复制到 Documents/QuizStudio/，避免二次序列化大体积 Base64
    if (cacheUri) {
      try {
        const res = await capCopyToDocuments(cap, safeName, `QuizStudio/${safeName}`);
        docsUri = res.uri;
        savedToDocs = true;
      } catch (e) {
        if (!lastErr) lastErr = String((e as Error)?.message ?? e ?? '');
      }
    } else {
      try {
        const res = await capWriteFile(cap, {
          path: `QuizStudio/${safeName}`,
          data: base64,
          directory: 'DOCUMENTS',
          recursive: true,
        });
        docsUri = res.uri;
        savedToDocs = true;
      } catch (e) {
        if (!lastErr) lastErr = String((e as Error)?.message ?? e ?? '');
      }
    }

    const shareUri = cacheUri || docsUri;
    if (!shareUri) {
      throw new Error(`无法写入手机存储${lastErr ? `（${lastErr}）` : ''}，请确认安装最新 APK`);
    }

    const shared = await capShareFile(cap, safeName, shareUri);
    if (savedToDocs && shared) return `已调起保存/分享，并备份至 Documents/QuizStudio/${safeName}`;
    if (savedToDocs) return `已保存到 Documents/QuizStudio/${safeName}`;
    if (shared) return '已调起系统分享面板，请选择「保存到文件」或发送到其他应用';
    throw new Error('文件已生成但未能调起系统分享，请更新至最新 APK');
  }

  // 手机浏览器 / PWA：优先尝试原生文件分享面板
  const isMobileTouch = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (isMobileTouch && typeof navigator.share === 'function' && typeof File !== 'undefined') {
    try {
      const file = new File([blob], safeName, { type: blob.type || 'application/octet-stream' });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({ title: safeName, files: [file] });
        return '已调起系统保存/分享面板';
      }
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return '已取消导出';
      // 其他错误自动回退到标准浏览器下载
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return '已导出到系统「下载」文件夹';
}
