import type { QuestionStat, Tombstone } from '../db/types';

/**
 * 增量合并：同 id 取 updatedAt 更新的一方；不存在则新增。
 * 若提供 tombstones，自动跳过已被删除（deletedAt >= updatedAt）的远程条目，
 * 并返回本地已被远程删除且未再编辑的条目 id 列表。
 */
export function mergeByUpdatedAt<T extends { updatedAt: number }>(
  existing: Map<string, T>,
  incoming: T[],
  keyOf: (item: T) => string,
  tombstones?: Map<string, Tombstone>,
): { toPut: T[]; toDeleteLocal: string[]; added: number; updated: number; skipped: number } {
  const toPut: T[] = [];
  const toDeleteLocal: string[] = [];
  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const item of incoming) {
    const k = keyOf(item);
    const tomb = tombstones?.get(k);
    if (tomb && tomb.deletedAt >= (item.updatedAt ?? 0)) {
      skipped++;
      continue;
    }
    const cur = existing.get(k);
    if (!cur) {
      toPut.push(item);
      added++;
    } else if ((item.updatedAt ?? 0) > (cur.updatedAt ?? 0)) {
      toPut.push(item);
      updated++;
    } else {
      skipped++;
    }
  }

  if (tombstones) {
    for (const [k, cur] of existing.entries()) {
      const tomb = tombstones.get(k);
      if (tomb && tomb.deletedAt >= (cur.updatedAt ?? 0)) {
        toDeleteLocal.push(k);
      }
    }
  }

  return { toPut, toDeleteLocal, added, updated, skipped };
}

/** 合并软删除墓碑：同 id 保留最新的 deletedAt */
export function mergeTombstones(
  existing: Map<string, Tombstone>,
  incoming: Tombstone[],
): { merged: Map<string, Tombstone>; toPut: Tombstone[] } {
  const merged = new Map(existing);
  const toPut: Tombstone[] = [];
  for (const t of incoming) {
    const cur = merged.get(t.id);
    if (!cur || t.deletedAt > cur.deletedAt) {
      merged.set(t.id, t);
      toPut.push(t);
    }
  }
  return { merged, toPut };
}

/**
 * 题目统计的用户自有字段（星标、笔记、手动移出错题本）按字段级安全合并：
 * - 普通刷题触发 rebuildStats 只会更新 stat.updatedAt，不会触碰 starredUpdatedAt / noteUpdatedAt
 * - 因此在设备 B 上刷题后同步回设备 A，绝不会覆盖设备 A 上写的笔记、星标或移出错题本状态
 * - 兼容旧版未带字段级时间戳的 .qbank.zip：双方均无字段时间戳时优先保留星标和非空笔记
 */
export function mergeQuestionStats(
  existing: Map<string, QuestionStat>,
  incoming: QuestionStat[],
): { toPut: QuestionStat[]; touchedIds: string[] } {
  const toPut: QuestionStat[] = [];
  const touchedIds: string[] = [];

  for (const inc of incoming) {
    const cur = existing.get(inc.questionId);
    if (!cur) {
      toPut.push(inc);
      touchedIds.push(inc.questionId);
      continue;
    }

    const curStarTs = cur.starredUpdatedAt ?? 0;
    const incStarTs = inc.starredUpdatedAt ?? 0;
    let starred = cur.starred;
    let starredUpdatedAt = cur.starredUpdatedAt;
    if (incStarTs > curStarTs) {
      starred = inc.starred;
      starredUpdatedAt = incStarTs;
    } else if (curStarTs === 0 && incStarTs === 0) {
      starred = cur.starred || inc.starred;
    }

    const curNoteTs = cur.noteUpdatedAt ?? 0;
    const incNoteTs = inc.noteUpdatedAt ?? 0;
    let note = cur.note;
    let noteUpdatedAt = cur.noteUpdatedAt;
    if (incNoteTs > curNoteTs) {
      note = inc.note;
      noteUpdatedAt = incNoteTs;
    } else if (curNoteTs === 0 && incNoteTs === 0) {
      if (!cur.note.trim() && inc.note.trim()) {
        note = inc.note;
      } else if (cur.note.trim() && inc.note.trim() && (inc.updatedAt ?? 0) > (cur.updatedAt ?? 0)) {
        note = inc.note;
      }
    }

    const wrongDismissedAt = Math.max(cur.wrongDismissedAt ?? 0, inc.wrongDismissedAt ?? 0);
    const updatedAt = Math.max(cur.updatedAt ?? 0, inc.updatedAt ?? 0);

    const changed =
      starred !== cur.starred ||
      starredUpdatedAt !== cur.starredUpdatedAt ||
      note !== cur.note ||
      noteUpdatedAt !== cur.noteUpdatedAt ||
      wrongDismissedAt !== (cur.wrongDismissedAt ?? 0) ||
      updatedAt !== cur.updatedAt;

    if (changed) {
      toPut.push({
        ...cur,
        starred,
        starredUpdatedAt,
        note,
        noteUpdatedAt,
        wrongDismissedAt,
        updatedAt,
      });
      touchedIds.push(inc.questionId);
    }
  }

  return { toPut, touchedIds };
}

/** 只追加不存在的记录（作答日志、媒体等不可变数据） */
export function appendMissing<T>(existingKeys: Set<string>, incoming: T[], keyOf: (item: T) => string): T[] {
  const seen = new Set(existingKeys);
  const out: T[] = [];
  for (const item of incoming) {
    const k = keyOf(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}
