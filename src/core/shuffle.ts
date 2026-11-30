import type { Option } from '../db/types';

/**
 * 选项中出现这些表述时，乱序会破坏题意（§9-3），需锁定原始顺序。
 */
const LOCK_PATTERNS: RegExp[] = [
  /以上|上述|前述|前面/,
  /全部|都对|都正确|均对|均正确|皆是|全对|都是/,
  /都不|均不|皆非|全错|都错|均错|无一/,
  /[A-HＡ-Ｈ]\s*[和与及、,，]\s*[A-HＡ-Ｈ]/,
  /all of the above|none of the above|both\s+[a-h]\s+and\s+[a-h]|neither|all of these|none of these/i,
];

export function shouldLockOrder(options: Option[]): boolean {
  return options.some((o) => LOCK_PATTERNS.some((re) => re.test(o.text)));
}

/** Fisher-Yates */
export function shuffle<T>(arr: T[], rand: () => number = Math.random): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const letterOf = (index: number) => LETTERS[index] ?? String(index + 1);
