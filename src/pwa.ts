let waitingWorker: ServiceWorker | null = null;
const updateListeners = new Set<(hasUpdate: boolean) => void>();

function notifyUpdate(hasUpdate: boolean) {
  updateListeners.forEach((fn) => fn(hasUpdate));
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

/** 注册离线缓存 Service Worker（仅在生产环境生效） */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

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
  if (!('serviceWorker' in navigator)) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('./');
    return !!(reg?.active || navigator.serviceWorker.controller);
  } catch {
    return false;
  }
}
