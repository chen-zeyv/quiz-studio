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
import { getPlatform } from '../core/platform';
import { useUI, type ColorMode, type ThemeName } from '../store/ui';
import { ShortcutHelp } from './SessionPage';
import { isOfflineReady } from '../pwa';
import { Badge, Button, Field, IconButton, Select, Toggle, confirmDialog, cx, toast, useModalLayer } from '../components/ui';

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
  const platform = getPlatform();
  const [section, setSection] = useState<SettingsSection | null>(null);
  const [desktopSection, setDesktopSection] = useState<SettingsSection>('appearance');
  // 移动端二级设置页纳入弹窗栈，按安卓返回键先回到设置一级列表
  useModalLayer(section !== null, () => setSection(null));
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
    setPrefs({ lastBackupAt: 0 });
    toast('全部本地数据已清空');
    navigate({ name: 'home' });
  };

  const menuItems: {
    id: SettingsSection;
    title: string;
    value: string;
    icon: typeof Palette;
    desktopOnly?: boolean;
  }[] = [
    {
      id: 'appearance',
      title: '外观与阅读',
      value: `${THEME_NAME[prefs.theme]} · ${prefs.fontSize}px`,
      icon: Palette,
    },
    {
      id: 'practice',
      title: '刷题与反馈',
      value: ORDER_LABEL[prefs.defaultOrder],
      icon: SlidersHorizontal,
    },
    {
      id: 'storage',
      title: '数据与存储',
      value: quota ? fmtBytes(quota.usage) : `${counts?.questions ?? 0} 题`,
      icon: Database,
    },
    {
      id: 'shortcuts',
      title: '快捷键',
      value: '键盘操作',
      icon: Keyboard,
      desktopOnly: true,
    },
  ];

  const renderDetail = (active: SettingsSection) => {
    if (active === 'appearance') {
      return (
        <div className="space-y-6">
          <div>
            <div className="mb-2.5 text-xs font-semibold tracking-wide text-muted">主题风格</div>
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
                      selected ? 'border-primary bg-primary-soft/45' : 'border-line bg-surface hover:border-muted/40',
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
                      {selected && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-5">
            <span className="text-sm font-medium">色彩模式</span>
            <div className="flex gap-1 rounded-lg bg-surface2 p-1">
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
                      'flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors sm:text-sm',
                      prefs.colorMode === m.id ? 'bg-surface text-fg shadow-2xs' : 'text-muted hover:text-fg',
                    )}
                  >
                    <Icon size={14} /> {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className={cx('grid gap-5 border-t border-line/70 pt-5', !platform.isAndroid && 'sm:grid-cols-2')}>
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
            {!platform.isAndroid && (
              <Field label={`内容宽度 · ${prefs.contentWidth}px`} className="hidden sm:block">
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
            )}
          </div>

          <div className="border-t border-line/70 pt-5">
            <div className="mb-1.5 text-xs text-muted">阅读预览</div>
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

          <div className="divide-y divide-line/60 border-y border-line/70">
            <Toggle checked={prefs.shuffleOptions} onChange={(v) => setPrefs({ shuffleOptions: v })} label="默认选项乱序" />
            <Toggle checked={!!prefs.instantSubmit} onChange={(v) => setPrefs({ instantSubmit: v })} label="练习单选/判断点选即判" />
            <Toggle checked={prefs.autoNext} onChange={(v) => setPrefs({ autoNext: v })} label="练习答对后自动下一题" />
            {platform.isTouch && (
              <Toggle
                checked={prefs.haptics !== false}
                onChange={(v) => {
                  setPrefs({ haptics: v });
                  if (v) triggerFeedback('tap', { forceHaptic: true, forceSound: false });
                }}
                label="触感震动反馈"
              />
            )}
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
      <div className="space-y-6">
        {/* 无边框存储概览带 */}
        <div className="border-b border-line/70 pb-5">
          <div className="flex flex-wrap items-baseline gap-x-8 gap-y-3 tabular-nums">
            {[
              ['题库', counts?.banks ?? 0],
              ['题目', counts?.questions ?? 0],
              ['作答', counts?.attempts ?? 0],
              ['图片', counts?.media ?? 0],
            ].map(([label, val]) => (
              <div key={String(label)}>
                <div className="text-xs text-muted">{label}</div>
                <div className="mt-0.5 text-2xl font-bold text-fg">{val}</div>
              </div>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-muted">
            <Badge tone="primary">{platform.label}</Badge>
            {platform.isNative ? (
              <Badge tone="ok">本地存储</Badge>
            ) : (
              <>
                {offlineReady && <Badge tone="ok">离线可用</Badge>}
                {persisted === true && <Badge tone="ok">持久化保护</Badge>}
                {persisted === false && <Badge tone="warn">标准缓存</Badge>}
              </>
            )}
            {quota && <span className="tabular-nums">已用 {fmtBytes(quota.usage)}</span>}
            {!platform.isNative && persisted === false && (
              <Button size="sm" variant="ghost" className="ml-auto" icon={<ShieldCheck size={14} />} onClick={requestPersist}>
                开启保护
              </Button>
            )}
          </div>
        </div>

        <div className="divide-y divide-line/60 border-b border-line/70">
          <button
            type="button"
            onClick={() => navigate({ name: 'io' })}
            className="flex w-full items-center justify-between py-3.5 text-left text-sm font-medium transition-colors hover:text-primary"
          >
            <span>备份与导出</span>
            <ChevronRight size={16} className="text-muted" />
          </button>
          <button
            type="button"
            disabled={cleaning}
            onClick={runCleanup}
            className="flex w-full items-center justify-between py-3.5 text-left text-sm font-medium transition-colors hover:text-primary disabled:opacity-50"
          >
            <span className="flex items-center gap-2">
              <Sparkles size={15} className="text-muted" /> 清理孤儿图片
            </span>
            <ChevronRight size={16} className="text-muted" />
          </button>
          <button
            type="button"
            onClick={clearAll}
            className="flex w-full items-center justify-between py-3.5 text-left text-sm font-medium text-bad transition-colors hover:opacity-80"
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
            <div className="mb-5 flex items-center gap-2 border-b border-line/70 pb-3">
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
            <div className="divide-y divide-line/60 border-y border-line/70">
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
                      className="flex w-full items-center gap-3 py-3.5 text-left transition-colors active:bg-surface2/50"
                    >
                      <Icon size={17} className="shrink-0 text-muted" />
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

      {/* 桌面端：左侧克制分类导航 + 右侧二级配置面板 */}
      <div className="hidden md:block">
        <h1 className="mb-6 text-2xl font-bold tracking-tight">设置</h1>
        <div className="grid grid-cols-[210px_1fr] items-start gap-10">
          <div className="space-y-0.5">
            {menuItems.map((m) => {
              const Icon = m.icon;
              const active = desktopSection === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setDesktopSection(m.id)}
                  className={cx(
                    'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors',
                    active ? 'bg-surface2/90 font-semibold text-fg' : 'text-muted hover:bg-surface2/45 hover:text-fg',
                  )}
                >
                  <Icon size={16} className={cx('shrink-0', active ? 'text-primary' : 'text-muted')} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] leading-tight">{m.title}</div>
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
