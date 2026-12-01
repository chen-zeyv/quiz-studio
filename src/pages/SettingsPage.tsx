import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ChevronLeft,
  ChevronRight,
  Database,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import { db } from '../db/schema';
import { cleanupOrphanMedia, clearAllData } from '../db/repo';
import { ORDER_LABEL, type PracticeOrder } from '../core/session';
import { triggerFeedback } from '../core/feedback';
import { useUI, type ColorMode, type ThemeName } from '../store/ui';
import { ShortcutHelp } from './SessionPage';
import { isOfflineReady } from '../pwa';
import { Badge, Button, Field, IconButton, Select, Toggle, confirmDialog, cx, toast } from '../components/ui';

type SettingsSection = 'appearance' | 'practice' | 'storage' | 'shortcuts';

const THEMES: { id: ThemeName; name: string; swatch: [string, string, string] }[] = [
  { id: 'modern', name: '现代灰', swatch: ['#f3f5f9', '#ffffff', '#3b5bdb'] },
  { id: 'paper', name: '护眼纸', swatch: ['#f1ead9', '#faf6eb', '#8a5a2b'] },
  { id: 'exam', name: '考场蓝', swatch: ['#edf1f6', '#ffffff', '#2563eb'] },
];

const COLOR_MODES: { id: ColorMode; label: string; icon: typeof Sun }[] = [
  { id: 'system', label: '跟随系统', icon: Monitor },
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
];

const THEME_NAME: Record<ThemeName, string> = { modern: '现代灰', paper: '护眼纸', exam: '考场蓝' };

function fmtBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsPage() {
  const { prefs, setPrefs, navigate } = useUI();
  const [section, setSection] = useState<SettingsSection | null>(null);
  const [desktopSection, setDesktopSection] = useState<SettingsSection>('appearance');
  const [quota, setQuota] = useState<{ usage: number; quota: number } | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [offlineReady, setOfflineReady] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const refreshQuota = () => {
    if (navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then((e) => setQuota({ usage: e.usage ?? 0, quota: e.quota ?? 0 }))
        .catch(() => {});
    }
    if (navigator.storage?.persisted) {
      navigator.storage
        .persisted()
        .then((ok) => setPersisted(ok))
        .catch(() => {});
    }
    isOfflineReady().then(setOfflineReady).catch(() => {});
  };

  useEffect(() => {
    refreshQuota();
  }, []);

  const requestPersist = async () => {
    if (!navigator.storage?.persist) return toast('当前环境不支持持久化保护', 'bad');
    try {
      const ok = await navigator.storage.persist();
      setPersisted(ok);
      if (ok) toast('已开启持久化存储保护', 'ok');
      else toast('暂未授予持久化权限');
    } catch {
      toast('申请失败', 'bad');
    }
  };

  const counts = useLiveQuery(async () => {
    const [banks, questions, attempts, media] = await Promise.all([
      db.banks.count(),
      db.questions.count(),
      db.attempts.count(),
      db.media.count(),
    ]);
    return { banks, questions, attempts, media };
  }, []);

  const runCleanup = async () => {
    setCleaning(true);
    try {
      const { removedCount, freedBytes } = await cleanupOrphanMedia();
      refreshQuota();
      if (removedCount === 0) toast('没有需要清理的孤儿图片');
      else toast(`已清理 ${removedCount} 张图片，释放 ${fmtBytes(freedBytes)}`, 'ok');
    } finally {
      setCleaning(false);
    }
  };

  const clearAll = async () => {
    const ok = await confirmDialog('清空全部本地数据？', '所有题库、作答记录、错题本和图片都会被永久清除且无法恢复。', {
      danger: true,
      okText: '确认清空',
    });
    if (!ok) return;
    await clearAllData();
    toast('全部本地数据已清空');
    navigate({ name: 'home' });
  };

  const menuItems: {
    id: SettingsSection;
    title: string;
    value: string;
    icon: typeof Palette;
    tone: string;
    desktopOnly?: boolean;
  }[] = [
    {
      id: 'appearance',
      title: '外观与阅读',
      value: `${THEME_NAME[prefs.theme]} · ${prefs.fontSize}px`,
      icon: Palette,
      tone: 'bg-primary-soft text-primary',
    },
    {
      id: 'practice',
      title: '刷题与反馈',
      value: ORDER_LABEL[prefs.defaultOrder],
      icon: SlidersHorizontal,
      tone: 'bg-ok-soft text-ok',
    },
    {
      id: 'storage',
      title: '数据与存储',
      value: quota ? fmtBytes(quota.usage) : `${counts?.questions ?? 0} 题`,
      icon: Database,
      tone: 'bg-warn-soft text-warn',
    },
    {
      id: 'shortcuts',
      title: '快捷键',
      value: '键盘操作',
      icon: Keyboard,
      tone: 'bg-surface2 text-fg',
      desktopOnly: true,
    },
  ];

  const renderDetail = (active: SettingsSection) => {
    if (active === 'appearance') {
      return (
        <div className="space-y-6">
          <div>
            <div className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-muted">主题风格</div>
            <div className="grid grid-cols-3 gap-2.5">
              {THEMES.map((t) => {
                const selected = prefs.theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      triggerFeedback('tap');
                      setPrefs({ theme: t.id });
                    }}
                    className={cx(
                      'flex flex-col rounded-xl border p-2.5 text-left transition-colors sm:p-3',
                      selected ? 'border-primary bg-primary-soft/60 ring-1 ring-primary' : 'border-line bg-surface hover:bg-surface2/60',
                    )}
                  >
                    <div className="mb-2.5 w-full overflow-hidden rounded-lg border border-black/10 p-2" style={{ background: t.swatch[0] }}>
                      <div className="mb-1.5 flex items-center gap-1">
                        <span className="h-1.5 w-6 rounded-full" style={{ background: t.swatch[2] }} />
                        <span className="h-1.5 w-3 rounded-full bg-black/15" />
                      </div>
                      <div className="rounded-md border border-black/8 p-1.5" style={{ background: t.swatch[1] }}>
                        <div className="h-1.5 w-3/4 rounded-full bg-black/15" />
                        <div className="mt-1 h-1.5 w-1/2 rounded-full opacity-80" style={{ background: t.swatch[2] }} />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold sm:text-sm">{t.name}</span>
                      {selected && <span className="h-2 w-2 rounded-full bg-primary" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-5">
            <span className="text-sm font-medium">色彩模式</span>
            <div className="flex gap-1 rounded-theme bg-surface2 p-1">
              {COLOR_MODES.map((m) => {
                const Icon = m.icon;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      triggerFeedback('tap');
                      setPrefs({ colorMode: m.id });
                    }}
                    className={cx(
                      'flex items-center gap-1.5 rounded-theme px-3 py-1 text-sm transition-colors',
                      prefs.colorMode === m.id ? 'bg-surface font-medium shadow-2xs' : 'text-muted hover:text-fg',
                    )}
                  >
                    <Icon size={14} /> {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 border-t border-line/70 pt-5 sm:grid-cols-2">
            <Field label={`刷题字号 · ${prefs.fontSize}px`}>
              <input
                type="range"
                min={13}
                max={22}
                value={prefs.fontSize}
                onChange={(e) => setPrefs({ fontSize: Number(e.target.value) })}
                className="w-full accent-[var(--primary)]"
              />
            </Field>
            <Field label={`内容宽度 · ${prefs.contentWidth}px`}>
              <input
                type="range"
                min={640}
                max={1120}
                step={20}
                value={prefs.contentWidth}
                onChange={(e) => setPrefs({ contentWidth: Number(e.target.value) })}
                className="w-full accent-[var(--primary)]"
              />
            </Field>
          </div>

          <div className="rounded-xl bg-surface px-4 py-3.5 ring-1 ring-line/70">
            <div className="font-reading leading-relaxed text-fg" style={{ fontSize: prefs.fontSize }}>
              1. 实践是检验真理的唯一标准，当前阅读字号为 {prefs.fontSize}px。
            </div>
          </div>
        </div>
      );
    }

    if (active === 'practice') {
      return (
        <div className="space-y-5">
          <Field label="默认出题顺序">
            <Select value={prefs.defaultOrder} onChange={(e) => setPrefs({ defaultOrder: e.target.value as PracticeOrder })} className="sm:max-w-xs">
              {(Object.keys(ORDER_LABEL) as PracticeOrder[]).map((o) => (
                <option key={o} value={o}>
                  {ORDER_LABEL[o]}
                </option>
              ))}
            </Select>
          </Field>

          <div className="divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface px-4 ring-1 ring-line/70">
            <Toggle checked={prefs.shuffleOptions} onChange={(v) => setPrefs({ shuffleOptions: v })} label="默认选项乱序" />
            <Toggle checked={prefs.autoNext} onChange={(v) => setPrefs({ autoNext: v })} label="练习答对后自动下一题" />
            <Toggle
              checked={prefs.haptics !== false}
              onChange={(v) => {
                setPrefs({ haptics: v });
                if (v) triggerFeedback('tap', { forceHaptic: true, forceSound: false });
              }}
              label="触感震动反馈"
            />
            <Toggle
              checked={prefs.soundEffects !== false}
              onChange={(v) => {
                setPrefs({ soundEffects: v });
                if (v) triggerFeedback('ok', { forceHaptic: false, forceSound: true });
              }}
              label="答题轻音效"
            />
            <Toggle checked={!!prefs.reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} label="减弱动画（极速模式）" />
          </div>
        </div>
      );
    }

    if (active === 'shortcuts') {
      return <ShortcutHelp />;
    }

    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 divide-x divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70 sm:grid-cols-4 sm:divide-y-0">
          {[
            ['题库', counts?.banks ?? 0],
            ['题目', counts?.questions ?? 0],
            ['作答', counts?.attempts ?? 0],
            ['图片', counts?.media ?? 0],
          ].map(([label, val]) => (
            <div key={String(label)} className="px-4 py-3.5 text-center">
              <div className="text-xl font-bold tabular-nums">{val}</div>
              <div className="mt-0.5 text-xs text-muted">{label}</div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface px-4 py-3 text-xs ring-1 ring-line/70">
          <div className="flex flex-wrap items-center gap-2 text-muted">
            {offlineReady && <Badge tone="ok">离线可用</Badge>}
            {persisted === true && <Badge tone="ok">持久化保护</Badge>}
            {persisted === false && <Badge tone="warn">标准缓存</Badge>}
            {quota && <span className="tabular-nums">已用 {fmtBytes(quota.usage)}</span>}
          </div>
          {persisted === false && (
            <Button size="sm" variant="soft" icon={<ShieldCheck size={14} />} onClick={requestPersist}>
              开启保护
            </Button>
          )}
        </div>

        <div className="divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
          <button
            type="button"
            onClick={() => navigate({ name: 'io' })}
            className="flex w-full items-center justify-between px-4 py-3.5 text-left text-sm font-medium transition-colors hover:bg-bg/70"
          >
            <span>备份与导出</span>
            <ChevronRight size={16} className="text-muted" />
          </button>
          <button
            type="button"
            disabled={cleaning}
            onClick={runCleanup}
            className="flex w-full items-center justify-between px-4 py-3.5 text-left text-sm font-medium transition-colors hover:bg-bg/70 disabled:opacity-50"
          >
            <span className="flex items-center gap-2">
              <Sparkles size={15} className="text-primary" /> 清理孤儿图片
            </span>
            <ChevronRight size={16} className="text-muted" />
          </button>
          <button
            type="button"
            onClick={clearAll}
            className="flex w-full items-center justify-between px-4 py-3.5 text-left text-sm font-medium text-bad transition-colors hover:bg-bad-soft/50"
          >
            <span className="flex items-center gap-2">
              <Trash2 size={15} /> 清空全部本地数据
            </span>
            <ChevronRight size={16} className="opacity-60" />
          </button>
        </div>
      </div>
    );
  };

  const activeMobileItem = section ? menuItems.find((m) => m.id === section) : null;

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-8 sm:py-8">
      {/* 移动端：原生两级列表 -> 详情视图 */}
      <div className="md:hidden">
        {section && activeMobileItem ? (
          <div>
            <div className="mb-5 flex items-center gap-2">
              <IconButton
                title="返回"
                onClick={() => {
                  triggerFeedback('tap');
                  setSection(null);
                }}
              >
                <ChevronLeft size={20} />
              </IconButton>
              <h1 className="text-lg font-bold">{activeMobileItem.title}</h1>
            </div>
            {renderDetail(section)}
          </div>
        ) : (
          <div>
            <h1 className="mb-4 text-xl font-bold">设置</h1>
            <div className="divide-y divide-line/60 overflow-hidden rounded-2xl bg-surface ring-1 ring-line/70">
              {menuItems
                .filter((m) => !m.desktopOnly)
                .map((m) => {
                  const Icon = m.icon;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        triggerFeedback('tap');
                        setSection(m.id);
                      }}
                      className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors active:bg-surface2/60"
                    >
                      <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-xl', m.tone)}>
                        <Icon size={16} />
                      </span>
                      <span className="min-w-0 flex-1 text-[15px] font-medium text-fg">{m.title}</span>
                      <span className="max-w-[40%] truncate text-xs text-muted">{m.value}</span>
                      <ChevronRight size={16} className="shrink-0 text-muted/70" />
                    </button>
                  );
                })}
            </div>
          </div>
        )}
      </div>

      {/* 桌面端：左侧分类导航 + 右侧二级配置面板（Master-Detail） */}
      <div className="hidden md:block">
        <h1 className="mb-6 text-2xl font-bold">设置</h1>
        <div className="grid grid-cols-[230px_1fr] items-start gap-8">
          <div className="space-y-1">
            {menuItems.map((m) => {
              const Icon = m.icon;
              const active = desktopSection === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setDesktopSection(m.id)}
                  className={cx(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                    active ? 'bg-surface font-semibold text-fg ring-1 ring-line/80 shadow-2xs' : 'text-muted hover:bg-surface/60 hover:text-fg',
                  )}
                >
                  <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', m.tone)}>
                    <Icon size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm leading-tight">{m.title}</div>
                    <div className="mt-0.5 truncate text-[11px] font-normal text-muted">{m.value}</div>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="min-w-0">{renderDetail(desktopSection)}</div>
        </div>
      </div>
    </div>
  );
}
