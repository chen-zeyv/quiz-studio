import { useUI } from '../store/ui';

export type FeedbackKind = 'tap' | 'ok' | 'bad' | 'milestone';

const VIBRATE_PATTERN: Record<FeedbackKind, number | number[]> = {
  tap: 8,
  ok: [12, 32, 18],
  bad: [26, 28, 26],
  milestone: [14, 28, 14, 28, 24],
};

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq: number, startOffset: number, duration: number, gainPeak: number, type: OscillatorType = 'sine') {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    // 忽略音频上下文限制错误
  }
}

function playSound(kind: FeedbackKind) {
  if (kind === 'tap') return; // 轻点选项仅震动不发声，避免刷题嘈杂
  if (kind === 'ok') {
    playTone(523.25, 0, 0.11, 0.055, 'triangle'); // C5
    playTone(659.25, 0.065, 0.14, 0.055, 'triangle'); // E5
    return;
  }
  if (kind === 'bad') {
    playTone(240, 0, 0.09, 0.05, 'sine');
    playTone(190, 0.075, 0.12, 0.05, 'sine');
    return;
  }
  if (kind === 'milestone') {
    playTone(523.25, 0, 0.1, 0.055, 'triangle'); // C5
    playTone(659.25, 0.07, 0.1, 0.055, 'triangle'); // E5
    playTone(783.99, 0.14, 0.18, 0.06, 'triangle'); // G5
  }
}

/** 统一触觉 + 轻音效反馈（遵循设置开关，零外部依赖，离线可用） */
export function triggerFeedback(kind: FeedbackKind, opts?: { forceHaptic?: boolean; forceSound?: boolean }) {
  const prefs = useUI.getState().prefs;
  const allowHaptic = opts?.forceHaptic ?? prefs.haptics !== false;
  const allowSound = opts?.forceSound ?? prefs.soundEffects !== false;

  if (allowHaptic && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(VIBRATE_PATTERN[kind]);
    } catch {
      // 忽略不支持震动的环境
    }
  }
  if (allowSound) {
    playSound(kind);
  }
}
