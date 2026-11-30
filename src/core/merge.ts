/**
 * 增量合并：同 id 取 updatedAt 更新的一方；不存在则新增。
 * 返回需要写入的记录（未变化的不返回）。
 */
export function mergeByUpdatedAt<T extends { updatedAt: number }>(
  existing: Map<string, T>,
  incoming: T[],
  keyOf: (item: T) => string,
): { toPut: T[]; added: number; updated: number; skipped: number } {
  const toPut: T[] = [];
  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const item of incoming) {
    const cur = existing.get(keyOf(item));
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
  return { toPut, added, updated, skipped };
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
