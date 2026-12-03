import { db } from './schema';
import {
  DEFAULT_GRADING,
  type Attempt,
  type Bank,
  type Chapter,
  type GradingRules,
  type Paper,
  type Question,
  type QuestionStat,
  type Session,
  type Tombstone,
  type TombstoneEntity,
} from './types';
import { now, sha256, uid } from '../core/id';
import { deriveStats, emptyStat } from '../core/stats';
import { shouldLockOrder } from '../core/shuffle';
import { buildRepairMutation, type RepairSelection } from '../core/repair';

const MEDIA_REF_RE = /media:([0-9a-f]{64})/g;

async function putTombstones(entries: { id: string; entity: TombstoneEntity }[], deletedAt = now()) {
  if (!entries.length) return;
  const rows: Tombstone[] = entries.map((e) => ({ id: e.id, entity: e.entity, deletedAt }));
  await db.tombstones.bulkPut(rows);
}

// ───────────────────────── 题库 ─────────────────────────

export async function createBank(name: string, description = ''): Promise<Bank> {
  const t = now();
  const bank: Bank = { id: uid(), name, description, grading: { ...DEFAULT_GRADING }, createdAt: t, updatedAt: t };
  await db.banks.add(bank);
  return bank;
}

export async function updateBank(id: string, patch: Partial<Omit<Bank, 'id'>>) {
  const prev = await db.banks.get(id);
  await db.banks.update(id, { ...patch, updatedAt: now() });
  // 若修改了错题移出所需的连续答对次数，立即同步重算该题库统计
  if (prev && patch.grading && patch.grading.wrongRemoveStreak !== prev.grading?.wrongRemoveStreak) {
    const qids = await db.questions.where('bankId').equals(id).primaryKeys();
    await rebuildStats(qids);
  }
}

export async function deleteBank(id: string) {
  const t = now();
  await db.transaction(
    'rw',
    [db.banks, db.chapters, db.questions, db.papers, db.attempts, db.stats, db.sessions, db.sourceFiles, db.tombstones],
    async () => {
      const [chapIds, qIds, paperIds, sessionIds, sfIds] = await Promise.all([
        db.chapters.where('bankId').equals(id).primaryKeys(),
        db.questions.where('bankId').equals(id).primaryKeys(),
        db.papers.where('bankId').equals(id).primaryKeys(),
        db.sessions.where('bankId').equals(id).primaryKeys(),
        db.sourceFiles.where('bankId').equals(id).primaryKeys(),
      ]);
      await db.chapters.where('bankId').equals(id).delete();
      await db.questions.where('bankId').equals(id).delete();
      await db.papers.where('bankId').equals(id).delete();
      await db.attempts.where('bankId').equals(id).delete();
      await db.stats.where('bankId').equals(id).delete();
      await db.sessions.where('bankId').equals(id).delete();
      await db.sourceFiles.where('bankId').equals(id).delete();
      await db.banks.delete(id);
      await putTombstones(
        [
          { id, entity: 'bank' },
          ...chapIds.map((cid) => ({ id: cid, entity: 'chapter' as const })),
          ...qIds.map((qid) => ({ id: qid, entity: 'question' as const })),
          ...paperIds.map((pid) => ({ id: pid, entity: 'paper' as const })),
          ...sessionIds.map((sid) => ({ id: sid, entity: 'session' as const })),
          ...sfIds.map((fid) => ({ id: fid, entity: 'sourceFile' as const })),
        ],
        t,
      );
    },
  );
  await cleanupOrphanMedia();
}

/** 删除题库内的某个来源文件记录，可选是否一并删除其导入的题目与关联套卷（原子事务） */
/** 从进行中的会话中剔除已删除题目，避免断点续刷撞上“本题已删除”空页 */
async function pruneActiveSessions(bankIds: string[], delSet: Set<string>, t: number): Promise<{ id: string; entity: TombstoneEntity }[]> {
  if (!bankIds.length || !delSet.size) return [];
  const sessions = await db.sessions.where('bankId').anyOf(bankIds).filter((s) => s.status === 'active').toArray();
  const toPut: Session[] = [];
  const toDel: string[] = [];
  for (const s of sessions) {
    if (!s.questionIds.some((id) => delSet.has(id))) continue;
    const kept = s.questionIds.filter((id) => !delSet.has(id));
    if (!kept.length) {
      toDel.push(s.id);
      continue;
    }
    const curId = s.questionIds[s.current];
    const nextIdx = curId && !delSet.has(curId) ? kept.indexOf(curId) : Math.min(s.current, kept.length - 1);
    toPut.push({ ...s, questionIds: kept, current: Math.max(0, nextIdx), updatedAt: t });
  }
  if (toPut.length) await db.sessions.bulkPut(toPut);
  if (toDel.length) await db.sessions.bulkDelete(toDel);
  return toDel.map((id) => ({ id, entity: 'session' }));
}

export async function deleteSourceFile(fileId: string, deleteRelatedQuestions: boolean) {
  let deletedIds: string[] = [];
  const t = now();
  await db.transaction(
    'rw',
    [db.sourceFiles, db.questions, db.stats, db.attempts, db.papers, db.sessions, db.tombstones],
    async () => {
      const sf = await db.sourceFiles.get(fileId);
      if (!sf) return;
      const qs = await db.questions.where('sourceFileId').equals(fileId).toArray();
      const ids = qs.map((q) => q.id);
      const tombs: { id: string; entity: TombstoneEntity }[] = [{ id: fileId, entity: 'sourceFile' }];
      if (deleteRelatedQuestions && ids.length) {
        const children = await db.questions.where('parentId').anyOf(ids).primaryKeys();
        deletedIds = Array.from(new Set([...ids, ...children]));
        const delSet = new Set(deletedIds);
        await db.questions.bulkDelete(deletedIds);
        await db.stats.bulkDelete(deletedIds);
        await db.attempts.where('questionId').anyOf(deletedIds).delete();
        deletedIds.forEach((qid) => tombs.push({ id: qid, entity: 'question' }));
        if (sf.paperId) {
          await db.papers.delete(sf.paperId);
          tombs.push({ id: sf.paperId, entity: 'paper' });
        }
        // 清理同题库其他套卷中引用了已删题目的条目
        const papers = await db.papers.where('bankId').equals(sf.bankId).toArray();
        const changedPapers = papers
          .filter((p) => p.items.some((it) => delSet.has(it.questionId)))
          .map((p) => ({ ...p, items: p.items.filter((it) => !delSet.has(it.questionId)), updatedAt: t }));
        if (changedPapers.length) await db.papers.bulkPut(changedPapers);
        tombs.push(...(await pruneActiveSessions([sf.bankId], delSet, t)));
      } else if (ids.length) {
        await db.questions.bulkPut(qs.map((q) => ({ ...q, sourceFileId: null, updatedAt: t })));
      }
      await db.sourceFiles.delete(fileId);
      await putTombstones(tombs, t);
    },
  );
  if (deletedIds.length) await cleanupOrphanMedia();
}

export async function getGrading(bankId: string, paperId?: string | null): Promise<GradingRules> {
  if (paperId) {
    const p = await db.papers.get(paperId);
    if (p?.grading) return { ...DEFAULT_GRADING, ...p.grading };
  }
  const b = await db.banks.get(bankId);
  return { ...DEFAULT_GRADING, ...(b?.grading ?? {}) };
}

// ───────────────────────── 章节 ─────────────────────────

export async function addChapter(bankId: string, parentId: string | null, name: string): Promise<Chapter> {
  const siblings = await db.chapters.where('bankId').equals(bankId).filter((c) => c.parentId === parentId).count();
  const ch: Chapter = { id: uid(), bankId, parentId, name, order: siblings, updatedAt: now() };
  await db.chapters.add(ch);
  return ch;
}

export async function renameChapter(id: string, name: string) {
  await db.chapters.update(id, { name, updatedAt: now() });
}

export async function moveChapter(id: string, delta: -1 | 1) {
  const ch = await db.chapters.get(id);
  if (!ch) return;
  const siblings = (await db.chapters.where('bankId').equals(ch.bankId).filter((c) => c.parentId === ch.parentId).toArray()).sort(
    (a, b) => a.order - b.order,
  );
  const i = siblings.findIndex((s) => s.id === id);
  const j = i + delta;
  if (j < 0 || j >= siblings.length) return;
  [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
  const t = now();
  await db.chapters.bulkPut(siblings.map((s, idx) => ({ ...s, order: idx, updatedAt: t })));
}

export function descendantChapterIds(all: Chapter[], rootId: string): string[] {
  const out = [rootId];
  const seen = new Set<string>([rootId]);
  for (let i = 0; i < out.length; i++) {
    for (const c of all) {
      if (c.parentId === out[i] && !seen.has(c.id)) {
        seen.add(c.id);
        out.push(c.id);
      }
    }
  }
  return out;
}

/** 删除章节及其子章节，其中题目移入“未分类” */
export async function deleteChapter(id: string) {
  const ch = await db.chapters.get(id);
  if (!ch) return;
  const all = await db.chapters.where('bankId').equals(ch.bankId).toArray();
  const ids = descendantChapterIds(all, id);
  const t = now();
  await db.transaction('rw', [db.chapters, db.questions, db.tombstones], async () => {
    const qs = await db.questions.where('chapterId').anyOf(ids).toArray();
    await db.questions.bulkPut(qs.map((q) => ({ ...q, chapterId: null, updatedAt: t })));
    await db.chapters.bulkDelete(ids);
    await putTombstones(ids.map((cid) => ({ id: cid, entity: 'chapter' })), t);
  });
}

/** 按“第一章/第一节”路径查找或创建章节，返回末级章节 id */
export async function ensureChapterPath(bankId: string, path: string[], cache?: Map<string, string>): Promise<string | null> {
  let parentId: string | null = null;
  let key = '';
  for (const raw of path) {
    const name = raw.trim();
    if (!name) continue;
    key += '/' + name;
    const cached = cache?.get(key);
    if (cached) {
      parentId = cached;
      continue;
    }
    const pid: string | null = parentId;
    const existing: Chapter | undefined = await db.chapters
      .where('bankId')
      .equals(bankId)
      .filter((c) => c.parentId === pid && c.name === name)
      .first();
    const ch: Chapter = existing ?? (await addChapter(bankId, pid, name));
    cache?.set(key, ch.id);
    parentId = ch.id;
  }
  return parentId;
}

// ───────────────────────── 题目 ─────────────────────────

export function blankQuestion(bankId: string, chapterId: string | null = null): Question {
  const t = now();
  return {
    id: uid(),
    bankId,
    chapterId,
    parentId: null,
    type: 'single',
    stem: '',
    options: [
      { id: uid(), text: '' },
      { id: uid(), text: '' },
      { id: uid(), text: '' },
      { id: uid(), text: '' },
    ],
    answer: [],
    analysis: '',
    tags: [],
    difficulty: 3,
    allowShuffle: true,
    version: 1,
    createdAt: t,
    updatedAt: t,
  };
}

/** 保存题目；已存在时版本号 +1（§9-4），同时将编辑器暂存的图片正式落盘 */
export async function saveQuestion(q: Question): Promise<Question> {
  const existing = await db.questions.get(q.id);
  const saved: Question = {
    ...q,
    tags: Array.from(new Set(q.tags.map((t) => t.trim()).filter(Boolean))),
    version: existing ? existing.version + 1 : q.version || 1,
    updatedAt: now(),
  };
  const usedMedia = new Set<string>();
  const joined = [saved.stem, saved.analysis, ...saved.options.map((o) => o.text), ...saved.answer].join('\n');
  for (const m of joined.matchAll(MEDIA_REF_RE)) usedMedia.add(m[1]);
  if (usedMedia.size) await commitStagedMedia(usedMedia);
  await db.questions.put(saved);
  return saved;
}

/** 新题默认的乱序开关：命中关键词则锁定 */
export function autoAllowShuffle(q: Pick<Question, 'options'>): boolean {
  return !shouldLockOrder(q.options);
}

/** 删除题目并级联清理子题、统计、作答记录、套卷引用、进行中会话与孤儿图片 */
export async function deleteQuestions(ids: string[]) {
  if (!ids.length) return;
  const t = now();
  await db.transaction('rw', [db.questions, db.stats, db.attempts, db.papers, db.sessions, db.sourceFiles, db.tombstones], async () => {
    const targets = (await db.questions.bulkGet(ids)).filter((q): q is Question => !!q);
    const children = await db.questions.where('parentId').anyOf(ids).toArray();
    const allQs = [...targets, ...children];
    const allIds = Array.from(new Set(allQs.map((q) => q.id)));
    const delSet = new Set(allIds);
    const bankIds = Array.from(new Set(allQs.map((q) => q.bankId)));
    const sfIds = Array.from(new Set(allQs.map((q) => q.sourceFileId).filter((x): x is string => !!x)));

    await db.questions.bulkDelete(allIds);
    await db.stats.bulkDelete(allIds);
    await db.attempts.where('questionId').anyOf(allIds).delete();
    const tombs: { id: string; entity: TombstoneEntity }[] = allIds.map((qid) => ({ id: qid, entity: 'question' }));

    // 同步清理套卷与进行中会话的已删题引用
    if (bankIds.length) {
      const papers = await db.papers.where('bankId').anyOf(bankIds).toArray();
      const changed = papers
        .filter((p) => p.items.some((it) => delSet.has(it.questionId)))
        .map((p) => ({ ...p, items: p.items.filter((it) => !delSet.has(it.questionId)), updatedAt: t }));
      if (changed.length) await db.papers.bulkPut(changed);
      tombs.push(...(await pruneActiveSessions(bankIds, delSet, t)));
    }
    await putTombstones(tombs, t);

    // 同步更新来源文件的题数统计
    for (const sfId of sfIds) {
      const sf = await db.sourceFiles.get(sfId);
      if (!sf) continue;
      const liveCount = await db.questions.where('sourceFileId').equals(sfId).filter((q) => q.type !== 'material').count();
      await db.sourceFiles.update(sfId, { questionCount: liveCount, updatedAt: t });
    }
  });
  await cleanupOrphanMedia();
}

export async function batchUpdateQuestions(
  ids: string[],
  patch: { chapterId?: string | null; addTags?: string[]; removeTags?: string[]; difficulty?: number },
) {
  const qs = (await db.questions.bulkGet(ids)).filter((q): q is Question => !!q);
  const t = now();
  const updated = qs.map((q) => {
    let tags = q.tags;
    if (patch.addTags?.length) tags = Array.from(new Set([...tags, ...patch.addTags]));
    if (patch.removeTags?.length) tags = tags.filter((x) => !patch.removeTags!.includes(x));
    return {
      ...q,
      tags,
      chapterId: patch.chapterId !== undefined ? patch.chapterId : q.chapterId,
      difficulty: patch.difficulty ?? q.difficulty,
      updatedAt: t,
    };
  });
  await db.questions.bulkPut(updated);
}

export async function renameTag(bankId: string, from: string, to: string) {
  const qs = await db.questions.where('tags').equals(from).filter((q) => q.bankId === bankId).toArray();
  const t = now();
  await db.questions.bulkPut(
    qs.map((q) => ({
      ...q,
      tags: Array.from(new Set(q.tags.map((x) => (x === from ? to : x)).filter(Boolean))),
      updatedAt: t,
    })),
  );
}

/** 原地无损清洗题库污染（保留题目/选项 ID 与全部刷题进度、错题本、收藏、笔记），并级联删除误切假题 */
export async function applyBankRepair(bankId: string, sel: RepairSelection): Promise<{ updated: number; deleted: number }> {
  const qs = await db.questions.where('bankId').equals(bankId).toArray();
  const { toUpdate, toDeleteIds } = buildRepairMutation(qs, sel);
  const t = now();
  if (toUpdate.length) {
    await db.questions.bulkPut(
      toUpdate.map((q) => ({
        ...q,
        version: (q.version || 1) + 1,
        updatedAt: t,
      })),
    );
  }
  if (toDeleteIds.length) {
    await deleteQuestions(toDeleteIds);
  }
  if (toUpdate.length || toDeleteIds.length) {
    await db.banks.update(bankId, { updatedAt: t });
  }
  return { updated: toUpdate.length, deleted: toDeleteIds.length };
}

// ───────────────────────── 套卷 ─────────────────────────

export async function savePaper(p: Paper) {
  await db.papers.put({ ...p, updatedAt: now() });
}

export async function deletePaper(id: string) {
  const t = now();
  await db.transaction('rw', [db.papers, db.tombstones], async () => {
    await db.papers.delete(id);
    await putTombstones([{ id, entity: 'paper' }], t);
  });
}

// ───────────────────────── 统计 / 作答 ─────────────────────────

export async function getStat(questionId: string, bankId: string): Promise<QuestionStat> {
  return (await db.stats.get(questionId)) ?? emptyStat(questionId, bankId);
}

export async function toggleStar(questionId: string, bankId: string) {
  const s = await getStat(questionId, bankId);
  const t = now();
  await db.stats.put({ ...s, starred: !s.starred, starredUpdatedAt: t, updatedAt: t });
}

export async function saveNote(questionId: string, bankId: string, note: string) {
  const s = await getStat(questionId, bankId);
  const t = now();
  await db.stats.put({ ...s, note, noteUpdatedAt: t, updatedAt: t });
}

/** 手动移出错题本并记录时间戳，防止后续重算统计时被旧作答记录重新拉回 */
export async function removeFromWrongBook(questionId: string, bankId: string) {
  const s = await getStat(questionId, bankId);
  const t = now();
  await db.stats.put({ ...s, inWrongBook: false, wrongDismissedAt: t, updatedAt: t });
}

/** 依据作答日志重新推导若干题目的统计（保留星标、笔记与手动移出错题本标记） */
export async function rebuildStats(questionIds: string[]) {
  if (questionIds.length === 0) return;
  const uniqueIds = Array.from(new Set(questionIds));
  const qs = (await db.questions.bulkGet(uniqueIds)).filter((q): q is Question => !!q);
  if (!qs.length) return;
  const bankRules = new Map<string, number>();
  for (const q of qs) {
    if (!bankRules.has(q.bankId)) bankRules.set(q.bankId, (await getGrading(q.bankId)).wrongRemoveStreak);
  }
  const attempts = await db.attempts.where('questionId').anyOf(qs.map((q) => q.id)).toArray();
  const byQ = new Map<string, Attempt[]>();
  for (const a of attempts) {
    const arr = byQ.get(a.questionId);
    if (arr) arr.push(a);
    else byQ.set(a.questionId, [a]);
  }
  const existing = await db.stats.bulkGet(qs.map((q) => q.id));
  const t = now();
  const out: QuestionStat[] = qs.map((q, i) => {
    const base = existing[i] ?? emptyStat(q.id, q.bankId);
    return {
      ...base,
      bankId: q.bankId,
      ...deriveStats(byQ.get(q.id) ?? [], bankRules.get(q.bankId) ?? 3, base.wrongDismissedAt ?? 0),
      updatedAt: Math.max(base.updatedAt, t),
    };
  });
  await db.stats.bulkPut(out);
}

export async function recordAttempt(a: Attempt) {
  await db.attempts.put(a);
  if (a.kind !== 'memorize') await rebuildStats([a.questionId]);
}

// ───────────────────────── 会话 ─────────────────────────

export async function saveSession(s: Session) {
  await db.sessions.put({ ...s, updatedAt: now() });
}

export async function patchSession(id: string, patch: Partial<Session>) {
  await db.sessions.update(id, { ...patch, updatedAt: now() });
}

export async function deleteSession(id: string) {
  const t = now();
  await db.transaction('rw', [db.sessions, db.tombstones], async () => {
    await db.sessions.delete(id);
    await putTombstones([{ id, entity: 'session' }], t);
  });
}

// ───────────────────────── 媒体与数据清理 ─────────────────────────

/** 预览阶段暂存的图片（仅存内存，用户确认导入后才落盘至 IndexedDB，避免取消导入堆积孤儿图） */
const stagedMediaMap = new Map<string, Blob>();

export async function stageMedia(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  const hash = await sha256(buf);
  if (!stagedMediaMap.has(hash)) {
    stagedMediaMap.set(hash, file);
  }
  return hash;
}

/** 将指定哈希集合中的暂存图片批量落盘至 IndexedDB，并释放对应暂存引用 */
export async function commitStagedMedia(hashes: Iterable<string>): Promise<number> {
  const unique = Array.from(new Set(hashes)).filter((h) => stagedMediaMap.has(h));
  if (!unique.length) return 0;
  const existing = await db.media.bulkGet(unique);
  const toPut: { hash: string; mime: string; blob: Blob; createdAt: number }[] = [];
  const t = now();
  unique.forEach((h, i) => {
    const blob = stagedMediaMap.get(h);
    stagedMediaMap.delete(h);
    if (!blob || existing[i]) return;
    toPut.push({ hash: h, mime: blob.type || 'application/octet-stream', blob, createdAt: t });
  });
  if (toPut.length) await db.media.bulkPut(toPut);
  return toPut.length;
}

/** 清理未导入的暂存图片及对应 Object URL */
export function clearStagedMedia(hashes?: Iterable<string>) {
  if (!hashes) {
    const all = Array.from(stagedMediaMap.keys());
    stagedMediaMap.clear();
    if (all.length) revokeMediaUrls(all);
    return;
  }
  const removed: string[] = [];
  for (const h of hashes) {
    if (stagedMediaMap.delete(h)) removed.push(h);
  }
  if (removed.length) revokeMediaUrls(removed);
}

export async function putMedia(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  const hash = await sha256(buf);
  stagedMediaMap.delete(hash);
  if (!(await db.media.get(hash))) {
    await db.media.put({ hash, mime: file.type || 'application/octet-stream', blob: file, createdAt: now() });
  }
  return hash;
}

const MAX_MEDIA_URLS = 400;
const mediaUrlCache = new Map<string, string>();
export async function mediaUrl(hash: string): Promise<string | null> {
  const cached = mediaUrlCache.get(hash);
  if (cached) {
    // LRU 刷新访问顺序，避免活跃图片被提前回收
    mediaUrlCache.delete(hash);
    mediaUrlCache.set(hash, cached);
    return cached;
  }
  const staged = stagedMediaMap.get(hash);
  const blob = staged ?? (await db.media.get(hash))?.blob;
  if (!blob) return null;
  if (mediaUrlCache.size >= MAX_MEDIA_URLS) {
    const oldest = mediaUrlCache.keys().next().value;
    if (oldest) {
      const oldUrl = mediaUrlCache.get(oldest);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      mediaUrlCache.delete(oldest);
    }
  }
  const url = URL.createObjectURL(blob);
  mediaUrlCache.set(hash, url);
  return url;
}

export function revokeMediaUrls(hashes?: string[]) {
  if (!hashes) {
    for (const url of mediaUrlCache.values()) URL.revokeObjectURL(url);
    mediaUrlCache.clear();
    return;
  }
  for (const h of hashes) {
    const url = mediaUrlCache.get(h);
    if (url) {
      URL.revokeObjectURL(url);
      mediaUrlCache.delete(h);
    }
  }
}

/** 扫描并清理未被任何题目引用的孤儿图片（仅先读主键哈希，避免全量拉取二进制 Blob） */
export async function cleanupOrphanMedia(): Promise<{ removedCount: number; freedBytes: number }> {
  const [questions, mediaKeys] = await Promise.all([db.questions.toArray(), db.media.toCollection().primaryKeys()]);
  if (!mediaKeys.length) return { removedCount: 0, freedBytes: 0 };
  const used = new Set<string>();
  for (const q of questions) {
    const text = [q.stem, q.analysis, ...q.options.map((o) => o.text), ...q.answer].join('\n');
    for (const m of text.matchAll(MEDIA_REF_RE)) used.add(m[1]);
  }
  const orphanHashes = mediaKeys.filter((h) => !used.has(h));
  if (!orphanHashes.length) return { removedCount: 0, freedBytes: 0 };
  const orphanItems = await db.media.bulkGet(orphanHashes);
  const freedBytes = orphanItems.reduce((sum, m) => sum + (m?.blob?.size ?? 0), 0);
  await db.media.bulkDelete(orphanHashes);
  revokeMediaUrls(orphanHashes);
  return { removedCount: orphanHashes.length, freedBytes };
}

/** 清空全部本地数据（包含所有表与媒体缓存） */
export async function clearAllData() {
  await db.transaction(
    'rw',
    [db.banks, db.chapters, db.questions, db.papers, db.attempts, db.stats, db.sessions, db.media, db.sourceFiles, db.tombstones],
    async () => {
      await Promise.all([
        db.banks.clear(),
        db.chapters.clear(),
        db.questions.clear(),
        db.papers.clear(),
        db.attempts.clear(),
        db.stats.clear(),
        db.sessions.clear(),
        db.media.clear(),
        db.sourceFiles.clear(),
        db.tombstones.clear(),
      ]);
    },
  );
  revokeMediaUrls();
}
