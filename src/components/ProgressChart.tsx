import { useEffect, useMemo, useState } from 'react';
import { TrendingDown, TrendingUp } from 'lucide-react';
import type { Attempt, Session } from '../db/types';
import { computeProgressTrend } from '../core/stats';
import { triggerFeedback } from '../core/feedback';
import { Badge, Card, cx } from './ui';

interface ChartPoint {
  key: string;
  label: string;
  value: number;
  detail: string;
  sub?: string;
}

function SvgTrendLine({
  points,
  selectedIdx,
  onSelect,
  tone = 'primary',
}: {
  points: ChartPoint[];
  selectedIdx: number;
  onSelect: (i: number) => void;
  tone?: 'primary' | 'ok';
}) {
  const W = 520;
  const H = 156;
  const padL = 32;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const coords = points.map((p, i) => {
    const x = points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
    const clamped = Math.max(0, Math.min(100, p.value));
    const y = padT + ((100 - clamped) / 100) * plotH;
    return { x, y, ...p };
  });

  const linePath = coords
    .map((c, i) => {
      if (i === 0) return `M ${c.x} ${c.y}`;
      const prev = coords[i - 1];
      const cx1 = prev.x + (c.x - prev.x) * 0.45;
      const cx2 = c.x - (c.x - prev.x) * 0.45;
      return `C ${cx1} ${prev.y}, ${cx2} ${c.y}, ${c.x} ${c.y}`;
    })
    .join(' ');

  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1].x} ${padT + plotH} L ${coords[0].x} ${padT + plotH} Z`
      : '';

  const strokeColor = tone === 'ok' ? 'var(--ok)' : 'var(--primary)';
  const gradId = tone === 'ok' ? 'trend-grad-ok' : 'trend-grad-primary';
  const labelStep = points.length <= 6 ? 1 : Math.ceil(points.length / 5);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none overflow-visible">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.22" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
        </linearGradient>
      </defs>

      {[0, 50, 100].map((v) => {
        const y = padT + ((100 - v) / 100) * plotH;
        return (
          <g key={v}>
            <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--line)" strokeDasharray={v === 0 ? undefined : '3 3'} strokeWidth="1" />
            <text x={padL - 6} y={y + 3.5} textAnchor="end" fontSize="10" fill="var(--muted)">
              {v}%
            </text>
          </g>
        );
      })}

      {coords.length >= 2 && <path d={areaPath} fill={`url(#${gradId})`} />}
      {coords.length >= 2 && (
        <path d={linePath} fill="none" stroke={strokeColor} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      )}

      {coords.map((c, i) => {
        const active = i === selectedIdx;
        const showXLabel = i === 0 || i === coords.length - 1 || i % labelStep === 0;
        return (
          <g
            key={c.key}
            className="cursor-pointer"
            onClick={() => {
              if (i !== selectedIdx) triggerFeedback('tap');
              onSelect(i);
            }}
            onMouseEnter={() => onSelect(i)}
          >
            {active && <line x1={c.x} y1={padT} x2={c.x} y2={padT + plotH} stroke={strokeColor} strokeOpacity="0.3" strokeDasharray="2 2" />}
            {/* 增大移动端触控点击热区 */}
            <circle cx={c.x} cy={c.y} r="14" fill="transparent" />
            {active && <circle cx={c.x} cy={c.y} r="9" fill={strokeColor} fillOpacity="0.16" />}
            <circle
              cx={c.x}
              cy={c.y}
              r={active ? 4.8 : 3.4}
              fill={active ? strokeColor : 'var(--surface)'}
              stroke={strokeColor}
              strokeWidth="2.2"
            />
            {showXLabel && (
              <text x={c.x} y={H - 6} textAnchor="middle" fontSize="10" fill={active ? 'var(--fg)' : 'var(--muted)'} fontWeight={active ? '600' : '400'}>
                {c.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** 首页动态进步分析看板：支持 14天/30天正确率曲线与模考成绩曲线切换 */
export function ProgressAnalyticsCard({ attempts, sessions, className }: { attempts: Attempt[]; sessions: Session[]; className?: string }) {
  const [view, setView] = useState<'14d' | '30d' | 'exam'>('14d');
  const days = view === '30d' ? 30 : 14;
  const trend = useMemo(() => computeProgressTrend(attempts, sessions, days), [attempts, sessions, days]);

  const points: ChartPoint[] = useMemo(() => {
    if (view === 'exam') {
      return trend.exams.map((e, i) => ({
        key: e.id,
        label: e.dateLabel,
        value: e.pct,
        detail: `${e.title} · ${e.score}/${e.fullScore}（${e.pct}%）`,
        sub: `第 ${i + 1} 次模考`,
      }));
    }
    return trend.daily.map((d) => ({
      key: d.date,
      label: d.label,
      value: d.accuracy,
      detail: `${d.date} · 正确率 ${d.accuracy}%`,
      sub: `刷题 ${d.count} 题（对 ${d.correct}）`,
    }));
  }, [trend, view]);

  const [selectedIdx, setSelectedIdx] = useState(0);
  useEffect(() => {
    setSelectedIdx(Math.max(0, points.length - 1));
  }, [points.length, view]);

  const activePoint = points[Math.min(selectedIdx, Math.max(0, points.length - 1))];
  const hasAny = trend.daily.length > 0 || trend.exams.length > 0;
  if (!hasAny) return null;

  return (
    <Card className={cx('mb-6 p-4 sm:p-5', className)}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-fg">进步曲线</h2>
          {trend.accDelta !== null && trend.accDelta !== 0 && (
            <Badge tone={trend.accDelta > 0 ? 'ok' : 'bad'}>
              {trend.accDelta > 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
              近 7 天 {trend.accDelta > 0 ? `+${trend.accDelta}%` : `${trend.accDelta}%`}
            </Badge>
          )}
        </div>
        <div className="flex gap-1 rounded-theme bg-surface2 p-0.5 text-xs">
          {(
            [
              ['14d', '近14天'],
              ['30d', '近30天'],
              ...(trend.exams.length > 0 ? ([['exam', '模考']] as const) : []),
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setView(k)}
              className={cx(
                'rounded-md px-2.5 py-1 transition-colors',
                view === k ? 'bg-surface font-medium text-fg shadow-2xs' : 'text-muted hover:text-fg',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {points.length === 0 ? (
        <div className="py-8 text-center text-xs text-muted">该时间段暂无作答数据</div>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-3 gap-2 text-center tabular-nums">
            <div className="rounded-xl bg-bg/75 py-2">
              <div className="text-sm font-bold text-fg">{points[points.length - 1]?.value ?? 0}%</div>
              <div className="text-[11px] text-muted">最近</div>
            </div>
            <div className="rounded-xl bg-bg/75 py-2">
              <div className="text-sm font-bold text-ok">{Math.max(...points.map((p) => p.value))}%</div>
              <div className="text-[11px] text-muted">区间最高</div>
            </div>
            <div className="rounded-xl bg-bg/75 py-2">
              <div className="text-sm font-bold text-primary">
                {view === 'exam' ? `${trend.exams.length} 场` : `${trend.daily.reduce((s, d) => s + d.count, 0)} 题`}
              </div>
              <div className="text-[11px] text-muted">{view === 'exam' ? '累计模考' : '区间刷题'}</div>
            </div>
          </div>
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bg/80 px-3 py-1.5 text-xs text-muted tabular-nums">
            <span className="truncate font-medium text-fg">{activePoint?.detail}</span>
            {activePoint?.sub && <span className="shrink-0">{activePoint.sub}</span>}
          </div>
          <SvgTrendLine points={points} selectedIdx={selectedIdx} onSelect={setSelectedIdx} tone={view === 'exam' ? 'ok' : 'primary'} />
        </>
      )}
    </Card>
  );
}

/** 模考结果页：同一套卷历轮得分曲线 */
export function PaperRoundsChart({
  rounds,
  currentSessionId,
  onSelectSession,
}: {
  rounds: { id: string; round: number; score: number; fullScore: number }[];
  currentSessionId: string;
  onSelectSession: (id: string) => void;
}) {
  const points: ChartPoint[] = rounds.map((r) => {
    const pct = r.fullScore > 0 ? Math.round((r.score / r.fullScore) * 100) : 0;
    return {
      key: r.id,
      label: `第${r.round}轮`,
      value: pct,
      detail: `第 ${r.round} 轮 · ${+r.score.toFixed(1)} / ${r.fullScore}（${pct}%）`,
    };
  });
  const currentIdx = Math.max(
    0,
    rounds.findIndex((r) => r.id === currentSessionId),
  );
  const firstPct = points[0]?.value ?? 0;
  const lastPct = points[points.length - 1]?.value ?? 0;
  const delta = lastPct - firstPct;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-muted tabular-nums">
        <span>{points[currentIdx]?.detail}</span>
        {delta !== 0 && (
          <Badge tone={delta > 0 ? 'ok' : 'bad'}>
            较首轮 {delta > 0 ? `+${delta}%` : `${delta}%`}
          </Badge>
        )}
      </div>
      <SvgTrendLine
        points={points}
        selectedIdx={currentIdx}
        onSelect={(i) => {
          const target = rounds[i];
          if (target) onSelectSession(target.id);
        }}
        tone="ok"
      />
    </div>
  );
}
