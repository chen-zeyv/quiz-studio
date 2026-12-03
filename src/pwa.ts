let waitingWorker: ServiceWorker | null = null;
const updateListeners = new Set<(hasUpdate: boolean) => void>();

function notifyUpdate(hasUpdate: boolean) {
  updateListeners.forEach((fn) => fn(hasUpdate));
}

/** 检测是否运行在原生壳（Capacitor Android/iOS 或 Tauri 桌面端） */
export function isNativeShell(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { Capacitor?: unknown; __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  return Boolean(w.Capacitor || w.__TAURI_INTERNALS__ || w.__TAURI__);
}

/** 订阅新版本更新通知（返回取消订阅函数） */
export function subscribeSwUpdate(fn: (hasUpdate: boolean) => void): () => void {
  updateListeners.add(fn);
  if (waitingWorker) fn(true);
  return () => updateListeners.delete(fn);
}

/** 立即激活新版本 Service Worker 并刷新页面 */
export function applySwUpdate() {
  if (!waitingWorker) {
    window.location.reload();
    return;
  }
  waitingWorker.postMessage({ type: 'SKIP_WAITING' });
}

/** 本地 localhost 预览不启用离线 SW，避免浏览器死锁在旧构建缓存 */
function isLocalhost(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
}

/**
 * 注册离线缓存 Service Worker：
 * - 原生壳（Android APK / Windows EXE）与本地 localhost 预览严禁注册 SW，
 *   且启动时主动注销旧版残留 SW 并清空旧缓存，避免覆盖安装或本地预览卡在旧版本。
 * - 线上纯浏览器 / PWA 环境正常注册离线缓存。
 */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  if (isNativeShell() || isLocalhost()) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .then(() =>
        typeof caches !== 'undefined'
          ? caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('quiz-studio-')).map((k) => caches.delete(k))))
          : undefined,
      )
      .then(() => {
        try {
          if (hadController && !sessionStorage.getItem('__sw_cleaned__')) {
            sessionStorage.setItem('__sw_cleaned__', '1');
            window.location.reload();
          }
        } catch {
          // 隐私模式或受限 WebView 禁用 sessionStorage 时静默忽略
        }
      })
      .catch(() => {});
    return;
  }

  if (!import.meta.env.PROD) return;

  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorker = reg.waiting;
          notifyUpdate(true);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              waitingWorker = installing;
              notifyUpdate(true);
            }
          });
        });
      })
      .catch(() => {
        // file:// 或不支持 SW 的环境静默忽略
      });
  });
}

/** 查询当前离线缓存是否已激活 */
export async function isOfflineReady(): Promise<boolean> {
  if (isNativeShell()) return true;
  if (!('serviceWorker' in navigator)) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('./');
    return !!(reg?.active || navigator.serviceWorker.controller);
  } catch {
    return false;
  }
}
