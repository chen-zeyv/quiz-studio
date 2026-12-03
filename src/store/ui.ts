import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { PracticeOrder } from '../core/session';

export type Route =
  | { name: 'home' }
  | { name: 'bank'; bankId: string }
  | { name: 'session'; sessionId: string }
  | { name: 'result'; sessionId: string }
  | { name: 'wrong' }
  | { name: 'starred' }
  | { name: 'io'; bankId?: string }
  | { name: 'settings' };

export type ThemeName = 'modern' | 'paper' | 'exam';
export type ColorMode = 'light' | 'dark' | 'system';

export interface Prefs {
  theme: ThemeName;
  colorMode: ColorMode;
  fontSize: number;
  /** 刷题区最大宽度（px） */
  contentWidth: number;
  shuffleOptions: boolean;
  /** 练习模式单选/判断点选即自动提交判分 */
  instantSubmit: boolean;
  /** 练习模式答对后自动跳下一题 */
  autoNext: boolean;
  defaultOrder: PracticeOrder;
  lastBackupAt: number;
  focusMode: boolean;
  /** 减弱动画 / 考前极速无延迟模式 */
  reduceMotion: boolean;
  /** 移动端触感震动反馈 */
  haptics: boolean;
  /** 答题轻音效反馈 */
  soundEffects: boolean;
}

interface UIState {
  route: Route;
  history: Route[];
  prefs: Prefs;
  /** 桌面端全局拖入待导入的文件队列（仅内存，不持久化） */
  pendingImportFiles: File[];
  navigate: (r: Route) => void;
  back: () => void;
  setPrefs: (p: Partial<Prefs>) => void;
  queueImportFiles: (files: File[]) => void;
  consumeImportFiles: () => File[];
}

export const useUI = create<UIState>()(
  persist(
    (set, get) => ({
      route: { name: 'home' },
      history: [],
      pendingImportFiles: [],
      prefs: {
        theme: 'modern',
        colorMode: 'system',
        fontSize: 16,
        contentWidth: 860,
        shuffleOptions: false,
        instantSubmit: false,
        autoNext: false,
        defaultOrder: 'sequential',
        lastBackupAt: 0,
        focusMode: false,
        reduceMotion: false,
        haptics: true,
        soundEffects: true,
      },
      navigate: (r) => {
        const cur = get().route;
        if (JSON.stringify(cur) === JSON.stringify(r)) return;
        set((s) => ({
          route: r,
          history: r.name === 'home' ? [] : [...s.history.slice(-30), s.route],
        }));
        if (typeof window !== 'undefined' && r.name !== 'home') {
          try {
            window.history.pushState({ quizRoute: r.name }, '');
          } catch {
            // 受限 WebView 静默忽略
          }
        }
      },
      back: () =>
        set((s) => {
          const h = s.history.slice();
          const prev = h.pop() ?? { name: 'home' };
          return { route: prev, history: h };
        }),
      setPrefs: (p) => set((s) => ({ prefs: { ...s.prefs, ...p } })),
      queueImportFiles: (files) => set({ pendingImportFiles: files }),
      consumeImportFiles: () => {
        const files = get().pendingImportFiles;
        if (files.length) set({ pendingImportFiles: [] });
        return files;
      },
    }),
    {
      name: 'quiz-studio-ui',
      partialize: (s) => ({ prefs: s.prefs, route: s.route }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<UIState>;
        return { ...current, ...p, prefs: { ...current.prefs, ...(p.prefs ?? {}) } };
      },
    },
  ),
);
