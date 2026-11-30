import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { registerServiceWorker } from './pwa';

// 申请持久化存储，降低浏览器在空间紧张时自动清理本地题库的风险
if (navigator.storage?.persist) {
  navigator.storage.persisted().then((ok) => {
    if (!ok) navigator.storage.persist().catch(() => {});
  });
}

// 生产环境注册离线缓存 Service Worker，支持断网秒开与版本更新提示
registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
