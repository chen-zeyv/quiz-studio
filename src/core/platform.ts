export type PlatformKind = 'android' | 'windows' | 'macos' | 'web';

export interface PlatformInfo {
  kind: PlatformKind;
  isCapacitor: boolean;
  isTauri: boolean;
  isNative: boolean;
  isAndroid: boolean;
  isWindows: boolean;
  isMac: boolean;
  isTouch: boolean;
  /** 键盘主修饰键展示：Mac 为 ⌘，Windows/其他为 Ctrl */
  modKey: '⌘' | 'Ctrl';
  label: string;
}

let cached: PlatformInfo | null = null;

export function getPlatform(): PlatformInfo {
  if (cached) return cached;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      kind: 'web',
      isCapacitor: false,
      isTauri: false,
      isNative: false,
      isAndroid: false,
      isWindows: false,
      isMac: false,
      isTouch: false,
      modKey: 'Ctrl',
      label: 'Web 离线版',
    };
  }
  const w = window as unknown as { Capacitor?: { getPlatform?: () => string }; __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  const ua = navigator.userAgent || '';
  const plat = navigator.platform || '';

  const isCapacitor = Boolean(w.Capacitor);
  const isTauri = Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
  const isNative = isCapacitor || isTauri;

  const capPlatform = w.Capacitor?.getPlatform?.();
  const isAndroid = capPlatform === 'android' || /Android/i.test(ua);
  const isMac = !isAndroid && /Mac|iPhone|iPad/i.test(plat || ua);
  const isWindows = !isAndroid && /Win/i.test(plat || ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const hasMatchMedia = typeof window.matchMedia === 'function';
  const coarseOnly = hasMatchMedia
    ? window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(pointer: fine)').matches
    : navigator.maxTouchPoints > 0;
  // 避免带触控屏的 Windows 笔记本（同时具备 fine 指针与 maxTouchPoints > 0）被误判为纯触屏移动端
  const isTouch = isAndroid || isIOS || coarseOnly;

  let kind: PlatformKind = 'web';
  if (isAndroid) kind = 'android';
  else if (isWindows) kind = 'windows';
  else if (isMac) kind = 'macos';

  let label = 'Web 离线版';
  if (isCapacitor && isAndroid) label = 'Android 客户端';
  else if (isTauri && isWindows) label = 'Windows 桌面版';
  else if (isTauri && isMac) label = 'macOS 桌面版';
  else if (isTauri) label = '桌面客户端';
  else if (isAndroid) label = 'Android 网页版';

  cached = {
    kind,
    isCapacitor,
    isTauri,
    isNative,
    isAndroid,
    isWindows,
    isMac,
    isTouch,
    modKey: isMac ? '⌘' : 'Ctrl',
    label,
  };
  return cached;
}
