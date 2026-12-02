import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeftRight, BookOpen, CircleAlert, FileUp, Library, Loader2, Moon, RefreshCw, Search, Settings, Star, Sun } from 'lucide-react';
import { useUI, type Route } from './store/ui';
import { db } from './db/schema';
import { applySwUpdate, subscribeSwUpdate } from './pwa';
import { triggerFeedback } from './core/feedback';
import { getPlatform } from './core/platform';
import { Button, DialogHost, Toaster, cx } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CommandSearch } from './components/CommandSearch';
import { HomePage } from './pages/HomePage';

const BankPage = lazy(() => import('./pages/BankPage').then((m) => ({ default: m.BankPage })));
const SessionPage = lazy(() => import('./pages/SessionPage').then((m) => ({ default: m.SessionPage })));
const ResultPage = lazy(() => import('./pages/ResultPage').then((m) => ({ default: m.ResultPage })));
const CollectionPage = lazy(() => import('./pages/CollectionPage').then((m) => ({ default: m.CollectionPage })));
const IOPage = lazy(() => import('./pages/IOPage').then((m) => ({ default: m.IOPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

function useApplyTheme() {
  const { theme, colorMode, reduceMotion } = useUI((s) => s.prefs);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const fn = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);
  const isDark = colorMode === 'dark' || (colorMode === 'system' && systemDark);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.platform = getPlatform().kind;
    root.classList.toggle('dark', isDark);
    root.classList.toggle('reduce-motion', !!reduceMotion);
    // 动态同步移动浏览器与安卓状态栏 theme-color，避免亮/暗/纸质主题顶部色块割裂
    const themeColors: Record<string, [string, string]> = {
      modern: ['#f3f5f9', '#0e1015'],
      paper: ['#f1ead9', '#1b1712'],
      exam: ['#edf1f6', '#0d1421'],
    };
    const color = (themeColors[theme] ?? themeColors.modern)[isDark ? 1 : 0];
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = color;
  }, [theme, isDark, reduceMotion]);
  return isDark;
}

const NAV: { route: Route; label: string; shortLabel: string; icon: typeof Library; match: Route['name'][] }[] = [
  { route: { name: 'home' }, label: '学习主页', shortLabel: '主页', icon: Library, match: ['home', 'bank'] },
  { route: { name: 'wrong' }, label: '错题攻坚', shortLabel: '错题', icon: CircleAlert, match: ['wrong'] },
  { route: { name: 'starred' }, label: '收藏与笔记', shortLabel: '收藏', icon: Star, match: ['starred'] },
  { route: { name: 'io' }, label: '导入 / 导出', shortLabel: '导入', icon: ArrowLeftRight, match: ['io'] },
  { route: { name: 'settings' }, label: '偏好设置', shortLabel: '设置', icon: Settings, match: ['settings'] },
];

/** 桌面端侧边导航：克制单色品牌头 + 全局搜索 + 最近题库直达 + 底部明暗切换 */
function DesktopRail({ isDark, onOpenSearch }: { isDark: boolean; onOpenSearch: () => void }) {
  const { route, navigate, setPrefs } = useUI();
  const wrongCount = useLiveQuery(() => db.stats.filter((s) => s.inWrongBook).count(), []) ?? 0;
  const recentBanks = useLiveQuery(() => db.banks.orderBy('updatedAt').reverse().limit(5).toArray(), []) ?? [];
  const platform = getPlatform();
  return (
    <aside className="no-print hidden w-56 shrink-0 flex-col border-r border-line/80 bg-bg md:flex">
      <div className="flex items-center gap-2.5 px-4 py-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-soft text-primary">
          <BookOpen size={16} />
        </div>
        <div>
          <div className="text-sm font-bold tracking-tight">刷题工作台</div>
          <div className="text-[11px] text-muted">Quiz Studio</div>
        </div>
      </div>

      <div className="mb-3 px-3">
        <button
          type="button"
          onClick={onOpenSearch}
          className="flex w-full items-center gap-2 rounded-lg border border-line/80 bg-surface px-2.5 py-1.5 text-xs text-muted transition-colors hover:border-primary/40 hover:text-fg"
        >
          <Search size={13} />
          <span className="flex-1 text-left">搜索…</span>
          <kbd className="rounded bg-surface2 px-1.5 py-0.5 text-[10px] font-medium">{platform.modKey === '⌘' ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 pb-3">
        <nav className="space-y-0.5">
          {NAV.map((n, idx) => {
            const active = n.match.includes(route.name);
            const Icon = n.icon;
            return (
              <button
                key={n.label}
                type="button"
                title={`${n.label} (Alt+${idx + 1})`}
                onClick={() => navigate(n.route)}
                className={cx(
                  'relative flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] transition-colors duration-150',
                  active
                    ? 'bg-surface2/90 font-semibold text-fg'
                    : 'text-muted hover:bg-surface2/50 hover:text-fg',
                )}
              >
                {active && <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r-full bg-primary" />}
                <Icon size={16} className={active ? 'text-primary' : undefined} />
                <span className="flex-1 text-left">{n.label}</span>
                {n.route.name === 'wrong' && wrongCount > 0 && (
                  <span className="rounded-full bg-bad-soft px-1.5 py-0.5 text-[11px] font-semibold text-bad tabular-nums">
                    {wrongCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {recentBanks.length > 0 && (
          <div className="mt-5 border-t border-line/70 pt-4">
            <div className="mb-1.5 px-3 text-[11px] font-semibold tracking-wide text-muted">最近题库</div>
            <div className="space-y-0.5">
              {recentBanks.map((b) => {
                const active = route.name === 'bank' && route.bankId === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => navigate({ name: 'bank', bankId: b.id })}
                    className={cx(
                      'flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-xs transition-colors',
                      active ? 'bg-primary-soft font-medium text-primary' : 'text-muted hover:bg-surface/70 hover:text-fg',
                    )}
                  >
                    <span className={cx('h-1.5 w-1.5 shrink-0 rounded-full', active ? 'bg-primary' : 'bg-line')} />
                    <span className="truncate">{b.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-line/70 p-3">
        <button
          type="button"
          onClick={() => setPrefs({ colorMode: isDark ? 'light' : 'dark' })}
          className="flex w-full items-center justify-between rounded-xl bg-surface/80 px-3 py-2 text-xs font-medium text-muted transition hover:bg-surface hover:text-fg"
        >
          <span className="flex items-center gap-2">
            {isDark ? <Sun size={14} className="text-warn" /> : <Moon size={14} className="text-primary" />}
            {isDark ? '切换浅色模式' : '切换深色模式'}
          </span>
          <span className="rounded bg-surface2 px-1.5 py-0.5 text-[10px]">{isDark ? '深色' : '浅色'}</span>
        </button>
      </div>
    </aside>
  );
}

/** 移动端原生底部 Tab 栏（Material 3 / iOS 胶囊选中态） */
function MobileTabBar() {
  const { route, navigate } = useUI();
  const wrongCount = useLiveQuery(() => db.stats.filter((s) => s.inWrongBook).count(), []) ?? 0;
  return (
    <nav className="no-print glass-surface pb-safe flex shrink-0 items-center justify-around border-t border-line/70 px-1 pt-1 md:hidden">
      {NAV.map((n) => {
        const active = n.match.includes(route.name);
        const Icon = n.icon;
        return (
          <button
            key={n.label}
            type="button"
            onClick={() => {
              if (!active) triggerFeedback('tap');
              navigate(n.route);
            }}
            className={cx(
              'relative flex min-h-[54px] flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[11px] transition-colors',
              active ? 'font-semibold text-primary' : 'text-muted',
            )}
          >
            <span
              className={cx(
                'relative flex h-7 w-12 items-center justify-center rounded-full transition-colors',
                active && 'bg-primary-soft text-primary',
              )}
            >
              <Icon size={19} strokeWidth={active ? 2.2 : 1.8} />
              {n.route.name === 'wrong' && wrongCount > 0 && (
                <span className="absolute right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-bad px-1 text-[10px] font-bold text-white tabular-nums">
                  {wrongCount > 99 ? '99+' : wrongCount}
                </span>
              )}
            </span>
            <span className="leading-none">{n.shortLabel}</span>
          </button>
        );
      })}
    </nav>
  );
}

function PageFallback() {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-sm text-muted">
      <Loader2 size={18} className="animate-spin text-primary" /> 页面加载中…
    </div>
  );
}

export function App() {
  const isDark = useApplyTheme();
  const route = useUI((s) => s.route);
  const navigate = useUI((s) => s.navigate);
  const queueImportFiles = useUI((s) => s.queueImportFiles);
  const focusMode = useUI((s) => s.prefs.focusMode);
  const [searchOpen, setSearchOpen] = useState(false);
  const [swUpdate, setSwUpdate] = useState(false);
  const [globalDrag, setGlobalDrag] = useState(false);
  const dragDepth = useRef(0);
  const isSession = route.name === 'session';
  const hideDesktopRail = isSession && focusMode;
  const hideMobileTabs = isSession;

  useEffect(() => subscribeSwUpdate(setSwUpdate), []);

  // 桌面端全局拖入题库文件直达导入（Windows 资源管理器 / macOS 访达直接拖进窗口任意位置）
  useEffect(() => {
    if (getPlatform().isAndroid) return;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      const cur = useUI.getState().route.name;
      if (cur === 'io' || cur === 'session') return;
      e.preventDefault();
      dragDepth.current++;
      setGlobalDrag(true);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      const cur = useUI.getState().route.name;
      if (cur === 'io' || cur === 'session') return;
      e.preventDefault();
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setGlobalDrag(false);
    };
    const onDrop = (e: DragEvent) => {
      dragDepth.current = 0;
      setGlobalDrag(false);
      const cur = useUI.getState().route;
      if (cur.name === 'io' || cur.name === 'session') return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      e.preventDefault();
      queueImportFiles(files);
      navigate({ name: 'io', bankId: cur.name === 'bank' ? cur.bankId : undefined });
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [navigate, queueImportFiles]);

  // 安卓系统返回键 / 手势返回与浏览器后退同步：优先关闭弹窗，再逐级返回上一页，避免直接退回桌面
  useEffect(() => {
    const onPop = () => {
      if (document.querySelector('[role="dialog"]')) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return;
      }
      const st = useUI.getState();
      if (st.route.name !== 'home') {
        st.back();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        navigate({ name: 'settings' });
        return;
      }
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (typing || document.querySelector('[role="dialog"]')) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === '/' && route.name !== 'session') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-5]$/.test(e.key)) {
        const item = NAV[Number(e.key) - 1];
        if (item) {
          e.preventDefault();
          navigate(item.route);
        }
      }
    };
    const onOpen = () => setSearchOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('open-command-search', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('open-command-search', onOpen);
    };
  }, [navigate, route.name]);

  let page: React.ReactNode;
  switch (route.name) {
    case 'bank':
      page = <BankPage key={route.bankId} bankId={route.bankId} />;
      break;
    case 'session':
      page = <SessionPage key={route.sessionId} sessionId={route.sessionId} />;
      break;
    case 'result':
      page = <ResultPage key={route.sessionId} sessionId={route.sessionId} />;
      break;
    case 'wrong':
      page = <CollectionPage key="wrong" kind="wrong" />;
      break;
    case 'starred':
      page = <CollectionPage key="starred" kind="starred" />;
      break;
    case 'io':
      page = <IOPage bankId={route.bankId} />;
      break;
    case 'settings':
      page = <SettingsPage />;
      break;
    default:
      page = <HomePage />;
  }

  return (
    <div className="pt-safe flex h-full w-full flex-col overflow-hidden bg-bg md:flex-row md:pt-0">
      {!hideDesktopRail && <DesktopRail isDark={isDark} onOpenSearch={() => setSearchOpen(true)} />}
      <main className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto bg-bg">
        <ErrorBoundary onResetHome={() => navigate({ name: 'home' })}>
          <Suspense fallback={<PageFallback />}>
            <div key={route.name} className="h-full">
              {page}
            </div>
          </Suspense>
        </ErrorBoundary>
      </main>
      {!hideMobileTabs && <MobileTabBar />}
      <CommandSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
      {globalDrag && (
        <div className="no-print glass-surface pointer-events-none fixed inset-4 z-[80] flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-primary text-primary shadow-xl">
          <FileUp size={32} />
          <div className="text-base font-semibold">松开即可导入题库文件</div>
        </div>
      )}
      {swUpdate && (
        <div className="no-print animate-toast-in fixed bottom-18 right-4 z-50 flex items-center gap-3 rounded-xl border border-primary/30 bg-surface px-4 py-2.5 text-xs shadow-lg md:bottom-5">
          <span className="font-medium text-fg">发现新版本，刷新即可生效</span>
          <Button size="sm" variant="primary" icon={<RefreshCw size={13} />} onClick={applySwUpdate}>
            立即更新
          </Button>
        </div>
      )}
      <Toaster />
      <DialogHost />
    </div>
  );
}
