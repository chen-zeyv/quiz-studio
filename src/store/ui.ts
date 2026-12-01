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
  navigate: (r: Route) => void;
  back: () => void;
  setPrefs: (p: Partial<Prefs>) => void;
}

export const useUI = create<UIState>()(
  persist(
    (set) => ({
      route: { name: 'home' },
      history: [],
      prefs: {
        theme: 'modern',
        colorMode: 'system',
        fontSize: 16,
        contentWidth: 860,
        shuffleOptions: false,
        autoNext: false,
        defaultOrder: 'sequential',
        lastBackupAt: 0,
        focusMode: false,
        reduceMotion: false,
        haptics: true,
        soundEffects: true,
      },
      navigate: (r) => set((s) => ({ route: r, history: [...s.history.slice(-30), s.route] })),
      back: () =>
        set((s) => {
          const h = s.history.slice();
          const prev = h.pop() ?? { name: 'home' };
          return { route: prev, history: h };
        }),
      setPrefs: (p) => set((s) => ({ prefs: { ...s.prefs, ...p } })),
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
