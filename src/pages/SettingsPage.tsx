import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Database, Monitor, Moon, Palette, ShieldCheck, SlidersHorizontal, Sparkles, Sun, Trash2 } from 'lucide-react';
import { db } from '../db/schema';
import { cleanupOrphanMedia, clearAllData } from '../db/repo';
import { ORDER_LABEL, type PracticeOrder } from '../core/session';
import { useUI, type ColorMode, type ThemeName } from '../store/ui';
import { ShortcutHelp } from './SessionPage';
import { isOfflineReady } from '../pwa';
import { Badge, Button, Card, Field, Select, Toggle, confirmDialog, cx, toast } from '../components/ui';

const THEMES: { id: ThemeName; name: string; desc: string; swatch: [string, string, string] }[] = [
  { id: 'modern', name: '极简现代效率风', desc: '留白克制、卡片边界清晰', swatch: ['#f7f7f8', '#ffffff', '#4f46e5'] },
  { id: 'paper', name: '护眼纸质阅读风', desc: '柔和暖米黄底色、衬线阅读排版', swatch: ['#f3ecd9', '#fbf6e9', '#8a5a2b'] },
  { id: 'exam', name: '拟真考场专业风', desc: '紧凑信息密度、偏严肃机考风格', swatch: ['#e9eef4', '#ffffff', '#1d4ed8'] },
];

const COLOR_MODES: { id: ColorMode; label: string; icon: typeof Sun }[] = [
  { id: 'system', label: '跟随系统', icon: Monitor },
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
];

export function SettingsPage() {
  const { prefs, setPrefs, navigate } = useUI();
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
    if (!navigator.storage?.persist) return toast('当前浏览器不支持持久化存储接口', 'bad');
    try {
      const ok = await navigator.storage.persist();
      setPersisted(ok);
      if (ok) toast('已开启浏览器持久化存储保护，数据不易被自动清理', 'ok');
      else toast('浏览器暂未授予持久化权限（添加到主屏幕或常用后通常会自动授予）');
    } catch {
      toast('申请持久化保护失败', 'bad');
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
      if (removedCount === 0) toast('当前没有未引用的孤儿图片');
      else toast(`已清理 ${removedCount} 张孤儿图片，释放 ${fmtBytes(freedBytes)}`, 'ok');
    } finally {
      setCleaning(false);
    }
  };

  const clearAll = async () => {
    const ok = await confirmDialog(
      '清空全部本地数据？',
      '所有题库、章节、来源文件记录、套卷、作答记录、错题本和图片都会被永久清除且无法恢复。请确认已导出 .qbank.zip 备份。',
      { danger: true, okText: '确认清空' },
    );
    if (!ok) return;
    await clearAllData();
    toast('全部本地数据已清空');
    navigate({ name: 'home' });
  };

  const fmtBytes = (b: number) => {
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-8 sm:py-8">
      <div>
        <h1 className="text-2xl font-bold">设置</h1>
        <p className="mt-1 text-sm text-muted">外观主题、刷题偏好、快捷键速查与本地存储管理</p>
      </div>

      {/* 外观与排版 */}
      <Card className="space-y-5 p-6">
        <div className="flex items-center gap-2 text-base font-semibold">
          <Palette size={18} /> 外观与阅读排版
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setPrefs({ theme: t.id })}
              className={cx(
                'rounded-theme border p-3.5 text-left transition',
                prefs.theme === t.id ? 'border-primary bg-primary-soft/60 ring-1 ring-primary' : 'border-line hover:bg-surface2',
              )}
            >
              <div className="mb-2 flex items-center gap-1.5">
                {t.swatch.map((c, i) => (
                  <span key={i} className="h-4 w-4 rounded-full border border-black/10" style={{ background: c }} />
                ))}
              </div>
              <div className="text-sm font-semibold">{t.name}</div>
              <div className="mt-0.5 text-xs text-muted">{t.desc}</div>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-medium">色彩模式</span>
          <div className="flex gap-1 rounded-theme bg-surface2 p-1">
            {COLOR_MODES.map((m) => {
              const Icon = m.icon;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPrefs({ colorMode: m.id })}
                  className={cx(
                    'flex items-center gap-1.5 rounded-theme px-3 py-1 text-sm transition',
                    prefs.colorMode === m.id ? 'bg-surface font-medium shadow-sm' : 'text-muted hover:text-fg',
                  )}
                >
                  <Icon size={14} /> {m.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={`刷题字号：${prefs.fontSize}px`}>
            <input
              type="range"
              min={13}
              max={22}
              value={prefs.fontSize}
              onChange={(e) => setPrefs({ fontSize: Number(e.target.value) })}
              className="w-full accent-[var(--primary)]"
            />
          </Field>
          <Field label={`内容区最大宽度：${prefs.contentWidth}px`}>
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
      </Card>

      {/* 刷题行为 */}
      <Card className="space-y-4 p-6">
        <div className="flex items-center gap-2 text-base font-semibold">
          <SlidersHorizontal size={18} /> 刷题行为偏好
        </div>
        <Field label="默认出题顺序">
          <Select value={prefs.defaultOrder} onChange={(e) => setPrefs({ defaultOrder: e.target.value as PracticeOrder })} className="max-w-xs">
            {(Object.keys(ORDER_LABEL) as PracticeOrder[]).map((o) => (
              <option key={o} value={o}>
                {ORDER_LABEL[o]}
              </option>
            ))}
          </Select>
        </Field>
        <Toggle
          checked={prefs.shuffleOptions}
          onChange={(v) => setPrefs({ shuffleOptions: v })}
          label="默认开启选项乱序（防背位置）"
          hint="含“以上/全对/A和B”等特征词的题目会自动锁定不打乱"
        />
        <Toggle
          checked={prefs.autoNext}
          onChange={(v) => setPrefs({ autoNext: v })}
          label="练习模式答对后自动跳转下一题"
          hint="答错、不确定或含解析的题仍停留当前题，方便看解析与记笔记"
        />
        <Toggle
          checked={!!prefs.reduceMotion}
          onChange={(v) => setPrefs({ reduceMotion: v })}
          label="减弱动画（考前极速模式）"
          hint="关闭切题滑入、展开与庆祝动效，适合考前冲刺零延迟连按"
        />
      </Card>

      {/* 快捷键速查 */}
      <ShortcutHelp />

      {/* 本地数据管理 */}
      <Card className="space-y-4 p-6">
        <div className="flex items-center gap-2 text-base font-semibold">
          <Database size={18} /> 本地存储与数据安全
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['题库', counts?.banks ?? 0],
            ['题目', counts?.questions ?? 0],
            ['作答记录', counts?.attempts ?? 0],
            ['媒体图片', counts?.media ?? 0],
          ].map(([label, val]) => (
            <div key={String(label)} className="rounded-theme bg-surface2 px-4 py-3">
              <div className="text-xl font-bold">{val}</div>
              <div className="text-xs text-muted">{label}</div>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-theme bg-bg/70 px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-muted">
            <span>离线运行：</span>
            {offlineReady ? <Badge tone="ok">已就绪（断网可用）</Badge> : <Badge>首次访问或开发模式</Badge>}
            <span>· 防清理保护：</span>
            {persisted === true ? (
              <Badge tone="ok">已开启持久化保护</Badge>
            ) : persisted === false ? (
              <Badge tone="warn">标准缓存（可能随系统清理）</Badge>
            ) : (
              <Badge>浏览器未提供状态</Badge>
            )}
            {quota && (
              <span className="tabular-nums">
                · 已用 {fmtBytes(quota.usage)}
                {quota.quota > 0 && ` / ${fmtBytes(quota.quota)}`}
              </span>
            )}
          </div>
          {persisted === false && (
            <Button size="sm" variant="soft" icon={<ShieldCheck size={14} />} onClick={requestPersist}>
              申请持久化保护
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="primary" onClick={() => navigate({ name: 'io' })}>
            导出 .qbank.zip 完整备份
          </Button>
          <Button icon={<Sparkles size={15} />} onClick={runCleanup} disabled={cleaning}>
            清理孤儿图片
          </Button>
          <Button variant="danger" icon={<Trash2 size={15} />} onClick={clearAll}>
            清空全部本地数据
          </Button>
        </div>
      </Card>
    </div>
  );
}
