import { useEffect, useState, useCallback } from 'react';
import { useInstance } from '../context/InstanceContext';
import {
    getAnalyticsFunnel, getAnalyticsAvgTime, getAnalyticsExportUrl,
    getAnalyticsHeatmap, getAnalyticsMessagesOverTime, getAnalyticsChannelBreakdown,
    getAnalyticsResponseTimes, getAnalyticsSmartSummary, getAnalyticsLeadsOverTime,
    getRevenueForecast,
} from '../api';
import {
    AlertCircle, TrendingDown, TrendingUp, Clock, Download, RefreshCw, FileText,
    FileSpreadsheet, AlertTriangle, Users, Zap, MessageSquare, BarChart3,
    ArrowUpRight, ArrowDownRight, Activity, Brain, Timer, Hash, Flame, Target,
    DollarSign, Wallet,
} from 'lucide-react';

// ═══════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════

interface FunnelTransition { fromStatus: string; toStatus: string; count: number; }
interface FunnelHole { from: string; to: string; advancedCount: number; totalFromStatus: number; dropRate: number; }
interface FunnelData { transitions: FunnelTransition[]; pipeline: Record<string, number>; holes: FunnelHole[]; bottleneck: FunnelHole | null; }
interface AvgTimeItem { status: string; avgHours: number; avgDays: number; sampleCount: number; }
interface AvgTimeData { data: AvgTimeItem[]; bottleneck: AvgTimeItem | null; }
interface HeatmapCell { dayOfWeek: number; hour: number; count: number; }
interface MsgDay { date: string; incoming: number; outgoing: number; total: number; }
interface ChannelRow { channel: string; count: number; }
interface ResponseTimeData { avgSeconds: number; medianSeconds: number; totalSamples: number; under30s: number; under60s: number; under300s: number; }
interface SmartSummary { totalClients: number; conversionRate: number; bookedClients: number; activeLeads: number; staleLeads: number; msgsToday: number; thisWeekLeads: number; velocityChange: number; triggersExecuted: number; profilesBuilt: number; activeSequences: number; statsByStatus: Record<string, number>; }
interface LeadDay { date: string; count: number; }

// ═══════════════════════════════════════════════
// Constants
// ═══════════════════════════════════════════════

const STATUS_LABELS: Record<string, string> = {
    new: 'Новые', qualified: 'Квалификация', audit: 'Аудит',
    offer: 'КП отправлено', booked: 'Записаны ✓', junk: 'Отказ',
};
const STATUS_COLORS: Record<string, string> = {
    new: '#3b82f6', qualified: '#8b5cf6', audit: '#06b6d4',
    offer: '#f59e0b', booked: '#22c55e', junk: '#ef4444',
};
const FUNNEL_ORDER = ['new', 'qualified', 'audit', 'offer', 'booked'];
const DAY_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const CHANNEL_LABELS: Record<string, { label: string; color: string; icon: string }> = {
    whatsapp: { label: 'WhatsApp', color: '#00c2ff', icon: '💬' },
    telegram: { label: 'Telegram', color: '#229ED9', icon: '✈️' },
    email: { label: 'Email', color: '#8b5cf6', icon: '📧' },
};

function fmtTime(hours: number): string {
    if (hours < 1) return `${Math.round(hours * 60)} мин`;
    if (hours < 24) return `${hours.toFixed(1)} ч`;
    return `${(hours / 24).toFixed(1)} дн`;
}
function fmtSeconds(s: number): string {
    if (s < 60) return `${s}с`;
    if (s < 3600) return `${Math.floor(s / 60)}м ${s % 60}с`;
    return `${Math.floor(s / 3600)}ч ${Math.floor((s % 3600) / 60)}м`;
}

// ═══════════════════════════════════════════════
// KPI Card
// ═══════════════════════════════════════════════

function KpiCard({ icon, label, value, sub, trend, trendLabel, color = '#00c2ff' }: {
    icon: React.ReactNode; label: string; value: string | number; sub?: string;
    trend?: number; trendLabel?: string; color?: string;
}) {
    return (
        <div className="bg-[#1a1d27] rounded-xl border border-[#2a2e3a] p-4 flex flex-col gap-2">
            <div className="flex items-center justify-between">
                <span className="text-[#8b8fa3] text-xs font-medium">{label}</span>
                <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: color + '15' }}>
                    {icon}
                </div>
            </div>
            <div className="flex items-end gap-2">
                <span className="text-2xl font-bold text-white">{value}</span>
                {sub && <span className="text-xs text-[#8b8fa3] mb-0.5">{sub}</span>}
            </div>
            {trend !== undefined && (
                <div className="flex items-center gap-1">
                    {trend >= 0
                        ? <ArrowUpRight size={12} className="text-green-400" />
                        : <ArrowDownRight size={12} className="text-red-400" />
                    }
                    <span className={`text-xs font-medium ${trend >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                        {trend >= 0 ? '+' : ''}{trend}%
                    </span>
                    {trendLabel && <span className="text-[10px] text-[#6b6f80] ml-1">{trendLabel}</span>}
                </div>
            )}
        </div>
    );
}

// ═══════════════════════════════════════════════
// AI Insights Panel
// ═══════════════════════════════════════════════

function InsightsPanel({ summary, responseTime }: { summary: SmartSummary; responseTime: ResponseTimeData | null }) {
    const insights: { text: string; type: 'success' | 'warning' | 'info' | 'danger' }[] = [];

    if (summary.conversionRate >= 20) insights.push({ text: `Конверсия ${summary.conversionRate}% — отличный результат! Продолжайте в том же духе.`, type: 'success' });
    else if (summary.conversionRate >= 10) insights.push({ text: `Конверсия ${summary.conversionRate}% — неплохо, но есть потенциал роста. Попробуйте персональные КП.`, type: 'info' });
    else if (summary.totalClients > 5) insights.push({ text: `Конверсия всего ${summary.conversionRate}% — попробуйте настроить автоматические триггеры для подогрева лидов.`, type: 'warning' });

    if (summary.staleLeads > 3) insights.push({ text: `${summary.staleLeads} лидов молчат >3 дней — настройте триггер «Тишина клиента» чтобы их реактивировать.`, type: 'danger' });
    if (summary.velocityChange > 20) insights.push({ text: `Поток лидов вырос на ${summary.velocityChange}% за неделю — хороший тренд!`, type: 'success' });
    else if (summary.velocityChange < -20 && summary.thisWeekLeads > 0) insights.push({ text: `Поток лидов упал на ${Math.abs(summary.velocityChange)}% — проверьте рекламные каналы.`, type: 'warning' });

    if (responseTime && responseTime.avgSeconds > 120 && responseTime.totalSamples > 10) insights.push({ text: `Среднее время ответа ${fmtSeconds(responseTime.avgSeconds)} — клиенты ожидают быстрее. Оптимизируйте AI промпт.`, type: 'info' });
    if (responseTime && responseTime.avgSeconds > 0 && responseTime.avgSeconds <= 30) insights.push({ text: `Молниеносная скорость ответа: ${fmtSeconds(responseTime.avgSeconds)} — клиенты довольны!`, type: 'success' });

    if (summary.triggersExecuted > 0) insights.push({ text: `Триггеры сработали ${summary.triggersExecuted} раз — автоматизация работает.`, type: 'info' });
    if (summary.activeSequences > 0) insights.push({ text: `${summary.activeSequences} клиентов сейчас в автоматических цепочках сообщений.`, type: 'info' });

    if (insights.length === 0) insights.push({ text: 'Начните работать с лидами — и аналитика покажет умные подсказки.', type: 'info' });

    const colors = {
        success: { bg: 'bg-green-500/8', border: 'border-green-500/20', text: 'text-green-400', icon: '✅' },
        warning: { bg: 'bg-amber-500/8', border: 'border-amber-500/20', text: 'text-amber-400', icon: '⚠️' },
        danger: { bg: 'bg-red-500/8', border: 'border-red-500/20', text: 'text-red-400', icon: '🔴' },
        info: { bg: 'bg-blue-500/8', border: 'border-blue-500/20', text: 'text-blue-400', icon: '💡' },
    };

    return (
        <div className="space-y-2">
            {insights.map((ins, i) => {
                const c = colors[ins.type];
                return (
                    <div key={i} className={`flex items-start gap-2.5 px-4 py-3 rounded-xl ${c.bg} border ${c.border}`}>
                        <span className="text-sm mt-0.5">{c.icon}</span>
                        <p className={`text-sm ${c.text}`}>{ins.text}</p>
                    </div>
                );
            })}
        </div>
    );
}

// ═══════════════════════════════════════════════
// Activity Heatmap
// ═══════════════════════════════════════════════

function ActivityHeatmap({ data }: { data: HeatmapCell[] }) {
    const maxCount = Math.max(...data.map(d => d.count), 1);
    const grid: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
    data.forEach(d => { grid[d.dayOfWeek][d.hour] = d.count; });

    return (
        <div className="overflow-x-auto">
            <div className="min-w-[600px]">
                {/* Hour labels */}
                <div className="flex gap-0.5 ml-10 mb-1">
                    {Array.from({ length: 24 }, (_, h) => (
                        <div key={h} className="flex-1 text-center text-[9px] text-[#6b6f80]">{h % 3 === 0 ? `${h}` : ''}</div>
                    ))}
                </div>
                {/* Rows */}
                {[1, 2, 3, 4, 5, 6, 0].map(day => (
                    <div key={day} className="flex items-center gap-0.5 mb-0.5">
                        <span className="w-9 text-right text-[10px] text-[#8b8fa3] pr-1">{DAY_SHORT[day]}</span>
                        {grid[day].map((count, h) => {
                            const intensity = count / maxCount;
                            const bg = count === 0 ? '#1a1d27' : `rgba(0, 194, 255, ${0.1 + intensity * 0.8})`;
                            return (
                                <div key={h} className="flex-1 h-6 rounded-sm cursor-pointer transition-all hover:scale-110 hover:z-10 relative group"
                                    style={{ backgroundColor: bg }}>
                                    {count > 0 && (
                                        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-2 py-1 bg-[#22262f] border border-[#2a2e3a] rounded text-[10px] text-white whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none z-20 shadow-lg">
                                            {DAY_SHORT[day]} {String(h).padStart(2, '0')}:00 — {count} сообщ.
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                ))}
                {/* Legend */}
                <div className="flex items-center justify-end gap-2 mt-2 mr-1">
                    <span className="text-[9px] text-[#6b6f80]">Меньше</span>
                    {[0.1, 0.3, 0.5, 0.7, 0.9].map(v => (
                        <div key={v} className="w-4 h-4 rounded-sm" style={{ backgroundColor: `rgba(0, 194, 255, ${v})` }} />
                    ))}
                    <span className="text-[9px] text-[#6b6f80]">Больше</span>
                </div>
            </div>
        </div>
    );
}

// ═══════════════════════════════════════════════
// Messages Bar Chart (pure SVG)
// ═══════════════════════════════════════════════

function MessagesChart({ data }: { data: MsgDay[] }) {
    if (data.length === 0) return <p className="text-sm text-[#8b8fa3] text-center py-8">Нет данных за выбранный период</p>;

    const W = 700, H = 200, padL = 35, padB = 28, padT = 10, padR = 10;
    const chartW = W - padL - padR;
    const chartH = H - padB - padT;
    const maxVal = Math.max(...data.map(d => d.total), 1);
    const barW = Math.max(3, Math.min(16, (chartW / data.length) * 0.65));
    const gap = (chartW - barW * data.length) / (data.length + 1);

    return (
        <div className="overflow-x-auto">
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ minWidth: 400 }}>
                {/* Grid lines */}
                {[0.25, 0.5, 0.75, 1].map(f => {
                    const y = padT + chartH * (1 - f);
                    return (
                        <g key={f}>
                            <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#2a2e3a" strokeWidth={0.5} />
                            <text x={padL - 4} y={y + 3} textAnchor="end" fontSize={9} fill="#6b6f80">{Math.round(maxVal * f)}</text>
                        </g>
                    );
                })}
                {/* Bars */}
                {data.map((d, i) => {
                    const x = padL + gap + i * (barW + gap);
                    const inH = (d.incoming / maxVal) * chartH;
                    const outH = (d.outgoing / maxVal) * chartH;
                    const inY = padT + chartH - inH;
                    const label = d.date.slice(5); // MM-DD
                    return (
                        <g key={d.date}>
                            {/* Incoming bar (bottom) */}
                            <rect x={x} y={inY} width={barW} height={inH} rx={2} fill="#3b82f6" opacity={0.85} />
                            {/* Outgoing bar (stacked on top) */}
                            <rect x={x} y={inY - outH} width={barW} height={outH} rx={2} fill="#00c2ff" opacity={0.85} />
                            {/* Date label (every few) */}
                            {(i % Math.max(1, Math.floor(data.length / 10)) === 0) && (
                                <text x={x + barW / 2} y={H - 6} textAnchor="middle" fontSize={8} fill="#6b6f80">{label}</text>
                            )}
                            {/* Tooltip area */}
                            <rect x={x - gap / 2} y={padT} width={barW + gap} height={chartH} fill="transparent" className="cursor-pointer">
                                <title>{d.date}: ↓{d.incoming} ↑{d.outgoing} (Σ{d.total})</title>
                            </rect>
                        </g>
                    );
                })}
                {/* Legend */}
                <rect x={W - 130} y={4} width={8} height={8} rx={2} fill="#3b82f6" />
                <text x={W - 118} y={12} fontSize={9} fill="#8b8fa3">Входящие</text>
                <rect x={W - 65} y={4} width={8} height={8} rx={2} fill="#00c2ff" />
                <text x={W - 53} y={12} fontSize={9} fill="#8b8fa3">Исходящие</text>
            </svg>
        </div>
    );
}

// ═══════════════════════════════════════════════
// Leads Over Time (sparkline)
// ═══════════════════════════════════════════════

function LeadsSparkline({ data }: { data: LeadDay[] }) {
    if (data.length < 2) return null;
    const W = 200, H = 50;
    const maxV = Math.max(...data.map(d => d.count), 1);
    const points = data.map((d, i) => {
        const x = (i / (data.length - 1)) * W;
        const y = H - (d.count / maxV) * (H - 6) - 3;
        return `${x},${y}`;
    }).join(' ');
    const areaPoints = `0,${H} ${points} ${W},${H}`;
    return (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H}>
            <polygon points={areaPoints} fill="url(#sparkGrad)" />
            <polyline points={points} fill="none" stroke="#00c2ff" strokeWidth={1.5} />
            <defs>
                <linearGradient id="sparkGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#00c2ff" stopOpacity="0.3" />
                    <stop offset="100%" stopColor="#00c2ff" stopOpacity="0" />
                </linearGradient>
            </defs>
        </svg>
    );
}

// ═══════════════════════════════════════════════
// Channel Breakdown (donut-like bars)
// ═══════════════════════════════════════════════

function ChannelBreakdown({ data }: { data: ChannelRow[] }) {
    const total = data.reduce((s, d) => s + d.count, 0) || 1;
    return (
        <div className="space-y-3">
            {data.map(ch => {
                const info = CHANNEL_LABELS[ch.channel] || { label: ch.channel, color: '#8b8fa3', icon: '📱' };
                const pct = Math.round((ch.count / total) * 100);
                return (
                    <div key={ch.channel}>
                        <div className="flex items-center justify-between text-sm mb-1">
                            <span className="flex items-center gap-2">
                                <span>{info.icon}</span>
                                <span className="text-white font-medium">{info.label}</span>
                            </span>
                            <span className="text-[#8b8fa3]">{ch.count} <span className="text-[10px]">({pct}%)</span></span>
                        </div>
                        <div className="w-full h-2 bg-[#22262f] rounded-full overflow-hidden">
                            <div className="h-full rounded-full transition-all duration-700" style={{ width: `${pct}%`, backgroundColor: info.color }} />
                        </div>
                    </div>
                );
            })}
            {data.length === 0 && <p className="text-sm text-[#8b8fa3] text-center py-4">Нет данных о каналах</p>}
        </div>
    );
}

// ═══════════════════════════════════════════════
// Response Time Gauge
// ═══════════════════════════════════════════════

function ResponseTimeGauge({ data }: { data: ResponseTimeData }) {
    if (data.totalSamples === 0) return <p className="text-sm text-[#8b8fa3] text-center py-6">Нет данных о времени ответа</p>;

    const pctUnder30 = Math.round((data.under30s / data.totalSamples) * 100);
    const pctUnder60 = Math.round((data.under60s / data.totalSamples) * 100);
    const pctUnder300 = Math.round((data.under300s / data.totalSamples) * 100);

    const rating = data.avgSeconds <= 15 ? 'Молниеносно ⚡' : data.avgSeconds <= 30 ? 'Отлично 🚀' : data.avgSeconds <= 60 ? 'Хорошо 👍' : data.avgSeconds <= 180 ? 'Нормально' : 'Медленно 🐌';
    const ratingColor = data.avgSeconds <= 30 ? 'text-green-400' : data.avgSeconds <= 60 ? 'text-amber-400' : 'text-red-400';

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between">
                <div>
                    <p className="text-3xl font-bold text-white">{fmtSeconds(data.avgSeconds)}</p>
                    <p className="text-xs text-[#8b8fa3]">Среднее время ответа</p>
                </div>
                <div className="text-right">
                    <p className={`text-lg font-bold ${ratingColor}`}>{rating}</p>
                    <p className="text-xs text-[#8b8fa3]">Медиана: {fmtSeconds(data.medianSeconds)}</p>
                </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
                {[
                    { label: '< 30с', pct: pctUnder30, color: '#22c55e' },
                    { label: '< 1мин', pct: pctUnder60, color: '#f59e0b' },
                    { label: '< 5мин', pct: pctUnder300, color: '#3b82f6' },
                ].map(b => (
                    <div key={b.label} className="text-center">
                        <div className="relative w-14 h-14 mx-auto mb-1">
                            <svg viewBox="0 0 36 36" className="w-full h-full -rotate-90">
                                <circle cx="18" cy="18" r="15.5" fill="none" stroke="#22262f" strokeWidth="3" />
                                <circle cx="18" cy="18" r="15.5" fill="none" stroke={b.color} strokeWidth="3"
                                    strokeDasharray={`${b.pct * 0.974} 100`} strokeLinecap="round" />
                            </svg>
                            <span className="absolute inset-0 flex items-center justify-center text-xs font-bold text-white">{b.pct}%</span>
                        </div>
                        <span className="text-[10px] text-[#8b8fa3]">{b.label}</span>
                    </div>
                ))}
            </div>
            <p className="text-[10px] text-[#6b6f80] text-center">На основе {data.totalSamples} ответов за 30 дней</p>
        </div>
    );
}

// ═══════════════════════════════════════════════
// Sankey Funnel (keep from original)
// ═══════════════════════════════════════════════

function SankeyFunnel({ data }: { data: FunnelData }) {
    const W = 600, H = 300, nodeW = 85;
    const gap = (W - nodeW * FUNNEL_ORDER.length) / (FUNNEL_ORDER.length - 1);
    const maxPipeline = Math.max(...FUNNEL_ORDER.map(s => data.pipeline[s] || 0), 1);

    const nodes = FUNNEL_ORDER.map((status, i) => {
        const count = data.pipeline[status] || 0;
        const barH = Math.max(8, (count / maxPipeline) * (H - 80));
        const x = i * (nodeW + gap);
        const y = (H - 40 - barH) / 2 + 20;
        return { status, count, x, y, h: barH };
    });

    const paths: { d: string; color: string; opacity: number; label: string }[] = [];
    for (let i = 0; i < nodes.length - 1; i++) {
        const from = nodes[i], to = nodes[i + 1];
        const total = from.count || 1;
        const advanced = data.transitions.find(t => t.fromStatus === from.status && t.toStatus === to.status);
        const advCount = advanced?.count || 0;
        const ratio = Math.min(advCount / total, 1);

        const fromH = from.h * ratio, toH = to.h * ratio;
        const cx1 = from.x + nodeW + (gap * 0.45), cx2 = to.x - (gap * 0.05);
        const fromY = from.y + (from.h - fromH) / 2, toY = to.y + (to.h - toH) / 2;

        const d = `M ${from.x + nodeW} ${fromY} C ${cx1} ${fromY}, ${cx2} ${toY}, ${to.x} ${toY} L ${to.x} ${toY + toH} C ${cx2} ${toY + toH}, ${cx1} ${fromY + fromH}, ${from.x + nodeW} ${fromY + fromH} Z`;
        const hole = data.holes.find(h => h.from === from.status && h.to === to.status);
        const isWorst = data.bottleneck?.from === from.status;
        const pct = hole ? Math.round(100 - hole.dropRate) : 0;
        paths.push({ d, color: isWorst ? '#ef4444' : STATUS_COLORS[from.status], opacity: 0.45, label: `${pct}%` });
    }

    return (
        <div className="overflow-x-auto">
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ minWidth: 440 }}>
                {paths.map((p, i) => {
                    const fromN = nodes[i], toN = nodes[i + 1];
                    const midX = fromN.x + nodeW + (gap / 2) - 16;
                    const midY = (fromN.y + toN.y) / 2 + fromN.h / 4;
                    return (
                        <g key={i}>
                            <path d={p.d} fill={p.color} opacity={p.opacity} />
                            <rect x={midX} y={midY - 10} width={32} height={18} rx={9} fill={p.color} opacity={0.9} />
                            <text x={midX + 16} y={midY + 4} textAnchor="middle" fontSize={11} fill="white" fontWeight="700">{p.label}</text>
                        </g>
                    );
                })}
                {nodes.map(n => (
                    <g key={n.status}>
                        <rect x={n.x} y={n.y} width={nodeW} height={n.h} rx={6} fill={STATUS_COLORS[n.status]} opacity={0.9} />
                        <text x={n.x + nodeW / 2} y={n.y - 8} textAnchor="middle" fontSize={9} fill="#8b8fa3" fontWeight="500">{STATUS_LABELS[n.status]}</text>
                        <text x={n.x + nodeW / 2} y={n.y + n.h / 2 + 5} textAnchor="middle" fontSize={n.h > 28 ? 18 : 13} fill="white" fontWeight="700">{n.count}</text>
                    </g>
                ))}
            </svg>
        </div>
    );
}

// ═══════════════════════════════════════════════
// Avg Time Chart
// ═══════════════════════════════════════════════

function AvgTimeChart({ data, bottleneck }: { data: AvgTimeItem[]; bottleneck: AvgTimeItem | null }) {
    const ALL = ['new', 'qualified', 'audit', 'offer', 'booked', 'junk'];
    const maxH = Math.max(...data.map(d => d.avgHours), 1);
    return (
        <div className="space-y-3">
            {ALL.map(st => {
                const item = data.find(d => d.status === st);
                const hrs = item?.avgHours || 0;
                const pct = (hrs / maxH) * 100;
                const isB = bottleneck?.status === st && hrs > 0;
                const c = isB ? '#ef4444' : STATUS_COLORS[st];
                return (
                    <div key={st} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                            <div className="flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: STATUS_COLORS[st] }} />
                                <span className="text-[#e4e6eb]">{STATUS_LABELS[st]}</span>
                                {isB && <span className="inline-flex items-center gap-1 text-[10px] text-red-400 bg-red-500/10 px-1.5 py-0.5 rounded-full"><AlertTriangle size={9} /> Узкое место</span>}
                            </div>
                            <div className="text-right">
                                <span className="font-bold text-white" style={{ color: c }}>{hrs > 0 ? fmtTime(hrs) : '—'}</span>
                                {item && item.sampleCount > 0 && <span className="text-[10px] text-[#8b8fa3] ml-1.5">({item.sampleCount})</span>}
                            </div>
                        </div>
                        <div className="w-full h-2 bg-[#22262f] rounded-full overflow-hidden">
                            <div className="h-full rounded-full transition-all duration-700" style={{ width: `${pct}%`, backgroundColor: c }} />
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

// ═══════════════════════════════════════════════
// Export Panel
// ═══════════════════════════════════════════════

function ExportPanel({ instanceId }: { instanceId: number }) {
    const [format, setFormat] = useState<'csv' | 'xlsx'>('xlsx');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');

    const handleExport = () => {
        const url = getAnalyticsExportUrl(instanceId, format, dateFrom || undefined, dateTo || undefined);
        const a = document.createElement('a'); a.href = url; a.download = '';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
    };

    return (
        <div className="space-y-4">
            <div className="flex gap-2">
                {[{ f: 'xlsx' as const, icon: <FileSpreadsheet size={14} />, label: 'Excel' }, { f: 'csv' as const, icon: <FileText size={14} />, label: 'CSV' }].map(o => (
                    <button key={o.f} onClick={() => setFormat(o.f)}
                        className={`flex items-center gap-2 px-4 py-2 rounded-lg border text-sm font-medium transition-all ${format === o.f ? 'border-[#00c2ff] bg-[#00c2ff]/10 text-[#00c2ff]' : 'border-[#2a2e3a] text-[#8b8fa3] hover:border-[#3a3e4a]'}`}>
                        {o.icon} {o.label}
                    </button>
                ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
                <div>
                    <label className="block text-[10px] text-[#8b8fa3] mb-1">Дата с</label>
                    <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
                        className="w-full bg-[#22262f] border border-[#2a2e3a] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#00c2ff]" />
                </div>
                <div>
                    <label className="block text-[10px] text-[#8b8fa3] mb-1">Дата по</label>
                    <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
                        className="w-full bg-[#22262f] border border-[#2a2e3a] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#00c2ff]" />
                </div>
            </div>
            <button onClick={handleExport}
                className="w-full flex items-center justify-center gap-2 bg-[#00c2ff] hover:bg-[#1ebe5d] text-white font-semibold py-2.5 px-6 rounded-xl transition-colors text-sm">
                <Download size={16} /> Скачать {format.toUpperCase()}
            </button>
        </div>
    );
}

// ═══════════════════════════════════════════════
// Main Page
// ═══════════════════════════════════════════════

export default function Analytics() {
    const { instances, currentInstanceId } = useInstance();
    const currentInstance = instances.find(i => i.id === currentInstanceId);

    const [funnelData, setFunnelData] = useState<FunnelData | null>(null);
    const [avgTimeData, setAvgTimeData] = useState<AvgTimeData | null>(null);
    const [heatmap, setHeatmap] = useState<HeatmapCell[]>([]);
    const [msgOverTime, setMsgOverTime] = useState<MsgDay[]>([]);
    const [channels, setChannels] = useState<ChannelRow[]>([]);
    const [responseTime, setResponseTime] = useState<ResponseTimeData | null>(null);
    const [summary, setSummary] = useState<SmartSummary | null>(null);
    const [leadsOverTime, setLeadsOverTime] = useState<LeadDay[]>([]);
    const [forecast, setForecast] = useState<any>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [msgDays, setMsgDays] = useState(30);

    const fetchAll = useCallback(async () => {
        if (!currentInstanceId) return;
        setLoading(true);
        setError(null);
        try {
            const [fRes, tRes, hRes, mRes, cRes, rRes, sRes, lRes, fcRes] = await Promise.all([
                getAnalyticsFunnel(currentInstanceId),
                getAnalyticsAvgTime(currentInstanceId),
                getAnalyticsHeatmap(currentInstanceId),
                getAnalyticsMessagesOverTime(currentInstanceId, msgDays),
                getAnalyticsChannelBreakdown(currentInstanceId),
                getAnalyticsResponseTimes(currentInstanceId),
                getAnalyticsSmartSummary(currentInstanceId),
                getAnalyticsLeadsOverTime(currentInstanceId, 30),
                getRevenueForecast(currentInstanceId).catch(() => ({ success: false })),
            ]);
            if (fRes.success) setFunnelData(fRes);
            if (tRes.success) setAvgTimeData(tRes);
            if (hRes.success) setHeatmap(hRes.heatmap || []);
            if (mRes.success) setMsgOverTime(mRes.data || []);
            if (cRes.success) setChannels(cRes.channels || []);
            if (rRes.success) setResponseTime(rRes.responseTime || null);
            if (sRes.success) setSummary(sRes.summary || null);
            if (lRes.success) setLeadsOverTime(lRes.data || []);
            if (fcRes.success) setForecast(fcRes.forecast || null);
        } catch (e: any) {
            setError(e?.message || 'Ошибка загрузки данных');
        } finally {
            setLoading(false);
        }
    }, [currentInstanceId, msgDays]);

    useEffect(() => { fetchAll(); }, [fetchAll]);

    if (!currentInstance) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-center">
                <AlertCircle size={40} className="text-[#8b8fa3] mb-4" />
                <h2 className="text-xl font-bold text-white mb-2">Нет активного бизнеса</h2>
                <p className="text-[#8b8fa3]">Создайте первый бизнес в разделе «Бизнесы»</p>
            </div>
        );
    }

    return (
        <div className="max-w-6xl mx-auto pb-10">
            {/* Header */}
            <div className="flex items-center justify-between mb-6">
                <div>
                    <h1 className="text-2xl font-bold text-white flex items-center gap-3">
                        <BarChart3 size={28} className="text-[#00c2ff]" />
                        Аналитика
                    </h1>
                    <p className="text-[#8b8fa3] mt-1 text-sm">
                        Бизнес: <span className="text-[#00c2ff] font-medium">{currentInstance.name}</span>
                    </p>
                </div>
                <button onClick={fetchAll} disabled={loading}
                    className="flex items-center gap-2 text-sm text-[#8b8fa3] hover:text-white transition-colors px-3 py-2 rounded-lg hover:bg-[#22262f]">
                    <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Обновить
                </button>
            </div>

            {error && (
                <div className="mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm flex items-center gap-2">
                    <AlertCircle size={16} /> {error}
                </div>
            )}

            {/* ─── KPI CARDS ─── */}
            {summary && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                    <KpiCard icon={<Users size={16} className="text-blue-400" />} label="Всего лидов" value={summary.totalClients}
                        sub={`${summary.thisWeekLeads} за неделю`} trend={summary.velocityChange} trendLabel="vs прошл. нед." color="#3b82f6" />
                    <KpiCard icon={<Target size={16} className="text-green-400" />} label="Конверсия" value={`${summary.conversionRate}%`}
                        sub={`${summary.bookedClients} записаны`} color="#22c55e" />
                    <KpiCard icon={<MessageSquare size={16} className="text-purple-400" />} label="Сообщений сегодня" value={summary.msgsToday}
                        color="#8b5cf6" />
                    <KpiCard icon={<Timer size={16} className="text-amber-400" />} label="Ср. ответ" color="#f59e0b"
                        value={responseTime ? fmtSeconds(responseTime.avgSeconds) : '—'}
                        sub={responseTime ? `${responseTime.totalSamples} ответов` : ''} />
                </div>
            )}

            {/* ─── ROW: AI Insights + Mini Stats ─── */}
            {summary && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
                    {/* AI Insights — 2 cols */}
                    <div className="lg:col-span-2 card">
                        <div className="card-header flex items-center gap-2">
                            <Brain size={18} className="text-purple-400" />
                            <h3 className="font-semibold text-white">AI-подсказки</h3>
                            <span className="text-[10px] text-[#6b6f80] ml-auto">Автоматический анализ</span>
                        </div>
                        <div className="card-body">
                            <InsightsPanel summary={summary} responseTime={responseTime} />
                        </div>
                    </div>

                    {/* Mini cards */}
                    <div className="space-y-3">
                        <div className="bg-[#1a1d27] rounded-xl border border-[#2a2e3a] p-4">
                            <div className="flex items-center gap-2 mb-2">
                                <Activity size={14} className="text-green-400" />
                                <span className="text-xs text-[#8b8fa3]">Активные лиды</span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-xl font-bold text-green-400">{summary.activeLeads}</span>
                                <span className="text-xs text-[#6b6f80]">писали {'<'}3 дн</span>
                            </div>
                        </div>
                        <div className="bg-[#1a1d27] rounded-xl border border-[#2a2e3a] p-4">
                            <div className="flex items-center gap-2 mb-2">
                                <Flame size={14} className="text-red-400" />
                                <span className="text-xs text-[#8b8fa3]">Остывают</span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-xl font-bold text-red-400">{summary.staleLeads}</span>
                                <span className="text-xs text-[#6b6f80]">молчат {'>'}3 дн</span>
                            </div>
                        </div>
                        <div className="bg-[#1a1d27] rounded-xl border border-[#2a2e3a] p-4">
                            <div className="flex items-center gap-2 mb-2">
                                <Zap size={14} className="text-amber-400" />
                                <span className="text-xs text-[#8b8fa3]">Автоматизация</span>
                            </div>
                            <div className="flex items-center gap-4">
                                <div>
                                    <span className="text-lg font-bold text-amber-400">{summary.triggersExecuted}</span>
                                    <span className="text-[10px] text-[#6b6f80] ml-1">триггеров</span>
                                </div>
                                <div>
                                    <span className="text-lg font-bold text-blue-400">{summary.activeSequences}</span>
                                    <span className="text-[10px] text-[#6b6f80] ml-1">в цепочках</span>
                                </div>
                            </div>
                        </div>
                        {/* Leads sparkline */}
                        {leadsOverTime.length > 1 && (
                            <div className="bg-[#1a1d27] rounded-xl border border-[#2a2e3a] p-4">
                                <div className="flex items-center gap-2 mb-2">
                                    <TrendingUp size={14} className="text-[#00c2ff]" />
                                    <span className="text-xs text-[#8b8fa3]">Новые лиды (30 дн)</span>
                                </div>
                                <LeadsSparkline data={leadsOverTime} />
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* ─── Messages Over Time ─── */}
            <div className="card mb-6">
                <div className="card-header flex items-center gap-2">
                    <Hash size={18} className="text-blue-400" />
                    <h3 className="font-semibold text-white">Сообщения по дням</h3>
                    <div className="ml-auto flex gap-1">
                        {[7, 14, 30, 90].map(d => (
                            <button key={d} onClick={() => setMsgDays(d)}
                                className={`px-2 py-0.5 rounded text-[10px] font-medium ${msgDays === d ? 'bg-blue-500/20 text-blue-400' : 'text-[#6b6f80] hover:text-[#8b8fa3]'}`}>
                                {d}д
                            </button>
                        ))}
                    </div>
                </div>
                <div className="card-body">
                    <MessagesChart data={msgOverTime} />
                </div>
            </div>

            {/* ─── ROW: Heatmap + Channels + Response Time ─── */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
                {/* Heatmap — 2 cols */}
                <div className="lg:col-span-2 card">
                    <div className="card-header flex items-center gap-2">
                        <Activity size={18} className="text-[#00c2ff]" />
                        <h3 className="font-semibold text-white">Тепловая карта активности</h3>
                        <span className="text-[10px] text-[#6b6f80] ml-auto">Когда клиенты пишут</span>
                    </div>
                    <div className="card-body">
                        <ActivityHeatmap data={heatmap} />
                    </div>
                </div>

                {/* Channels + Response Time */}
                <div className="space-y-4">
                    <div className="card">
                        <div className="card-header flex items-center gap-2">
                            <MessageSquare size={16} className="text-[#00c2ff]" />
                            <h3 className="font-semibold text-white text-sm">Каналы</h3>
                        </div>
                        <div className="card-body">
                            <ChannelBreakdown data={channels} />
                        </div>
                    </div>
                    <div className="card">
                        <div className="card-header flex items-center gap-2">
                            <Timer size={16} className="text-amber-400" />
                            <h3 className="font-semibold text-white text-sm">Скорость ответа</h3>
                        </div>
                        <div className="card-body">
                            {responseTime ? <ResponseTimeGauge data={responseTime} /> : <p className="text-sm text-[#8b8fa3] text-center py-4">Загрузка...</p>}
                        </div>
                    </div>
                </div>
            </div>

            {/* ─── Conversion Funnel ─── */}
            <div className="card mb-6">
                <div className="card-header flex items-center gap-2">
                    <TrendingDown size={18} className="text-[#00c2ff]" />
                    <h3 className="font-semibold text-white">Воронка конверсий</h3>
                    <span className="text-xs text-[#8b8fa3] ml-auto">Переходы между этапами</span>
                </div>
                <div className="card-body">
                    {loading && !funnelData ? (
                        <div className="flex items-center justify-center h-40 text-[#8b8fa3]"><RefreshCw className="animate-spin mr-2" size={18} /> Загрузка...</div>
                    ) : funnelData ? (
                        <>
                            {funnelData.bottleneck && funnelData.bottleneck.totalFromStatus > 0 && (
                                <div className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/20 flex items-start gap-2 text-sm">
                                    <AlertTriangle size={16} className="text-red-400 mt-0.5 shrink-0" />
                                    <div>
                                        <span className="text-red-400 font-semibold">Узкое место: </span>
                                        <span className="text-[#e4e6eb]">{STATUS_LABELS[funnelData.bottleneck.from]} → {STATUS_LABELS[funnelData.bottleneck.to]}: {funnelData.bottleneck.dropRate}% не идут дальше</span>
                                    </div>
                                </div>
                            )}
                            <SankeyFunnel data={funnelData} />
                            {funnelData.holes.length > 0 && (
                                <div className="mt-6">
                                    <h4 className="text-sm font-medium text-[#8b8fa3] mb-3">Детализация переходов</h4>
                                    <div className="overflow-x-auto">
                                        <table className="w-full text-sm">
                                            <thead>
                                                <tr className="text-[#8b8fa3] text-xs border-b border-[#2a2e3a]">
                                                    <th className="text-left pb-2 font-medium">Переход</th>
                                                    <th className="text-right pb-2 font-medium">Прошло</th>
                                                    <th className="text-right pb-2 font-medium">Всего</th>
                                                    <th className="text-right pb-2 font-medium">Отток</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {funnelData.holes.map((h, i) => {
                                                    const isWorst = funnelData.bottleneck?.from === h.from;
                                                    return (
                                                        <tr key={i} className={`border-b border-[#1a1d26] ${isWorst ? 'bg-red-500/5' : ''}`}>
                                                            <td className="py-2.5">
                                                                <span className="text-[#e4e6eb]">{STATUS_LABELS[h.from]}</span>
                                                                <span className="text-[#8b8fa3] mx-1.5">→</span>
                                                                <span className="text-[#e4e6eb]">{STATUS_LABELS[h.to]}</span>
                                                                {isWorst && <span className="text-[10px] text-red-400 ml-1.5">⚠ дыра</span>}
                                                            </td>
                                                            <td className="py-2.5 text-right text-[#00c2ff] font-medium">{h.advancedCount}</td>
                                                            <td className="py-2.5 text-right text-[#8b8fa3]">{h.totalFromStatus}</td>
                                                            <td className="py-2.5 text-right">
                                                                <span className={`font-bold ${h.dropRate > 50 ? 'text-red-400' : h.dropRate > 25 ? 'text-amber-400' : 'text-[#8b8fa3]'}`}>{h.dropRate}%</span>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            )}
                            {funnelData.transitions.length === 0 && <div className="text-center py-8 text-[#8b8fa3] text-sm">Данные появятся по мере работы с лидами</div>}
                        </>
                    ) : null}
                </div>
            </div>

            {/* ─── REVENUE FORECAST ─── */}
            {forecast && (
                <div className="card mb-6">
                    <div className="card-header flex items-center gap-2">
                        <Wallet size={18} className="text-emerald-400" />
                        <h3 className="font-semibold text-white">Прогноз выручки (Pipeline)</h3>
                        <span className="text-[10px] text-[#6b6f80] ml-auto">На основе бюджетов и вероятностей</span>
                    </div>
                    <div className="card-body">
                        {/* KPI row */}
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                            <div className="bg-[#22262f] rounded-xl p-4 border border-[#2a2e3a]">
                                <div className="flex items-center gap-2 mb-1">
                                    <DollarSign size={14} className="text-emerald-400" />
                                    <span className="text-[10px] text-[#8b8fa3] uppercase">Pipeline</span>
                                </div>
                                <span className="text-xl font-bold text-white">{forecast.totalPipelineValue.toLocaleString('ru-RU')} ₽</span>
                            </div>
                            <div className="bg-[#22262f] rounded-xl p-4 border border-[#2a2e3a]">
                                <div className="flex items-center gap-2 mb-1">
                                    <Target size={14} className="text-blue-400" />
                                    <span className="text-[10px] text-[#8b8fa3] uppercase">Взвешенный</span>
                                </div>
                                <span className="text-xl font-bold text-blue-400">{forecast.weightedPipelineValue.toLocaleString('ru-RU')} ₽</span>
                            </div>
                            <div className="bg-[#22262f] rounded-xl p-4 border border-[#2a2e3a]">
                                <div className="flex items-center gap-2 mb-1">
                                    <DollarSign size={14} className="text-green-400" />
                                    <span className="text-[10px] text-[#8b8fa3] uppercase">Получено</span>
                                </div>
                                <span className="text-xl font-bold text-green-400">{forecast.totalRevenue.toLocaleString('ru-RU')} ₽</span>
                            </div>
                            <div className="bg-[#22262f] rounded-xl p-4 border border-[#2a2e3a]">
                                <div className="flex items-center gap-2 mb-1">
                                    <Users size={14} className="text-purple-400" />
                                    <span className="text-[10px] text-[#8b8fa3] uppercase">Сделки</span>
                                </div>
                                <span className="text-xl font-bold text-white">{forecast.activeDeals}</span>
                                <span className="text-xs text-[#8b8fa3] ml-1">/ {forecast.completedDeals} завершены</span>
                            </div>
                        </div>

                        {/* Deals table */}
                        {forecast.deals && forecast.deals.length > 0 && (
                            <div className="overflow-x-auto">
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="text-[#8b8fa3] text-xs border-b border-[#2a2e3a]">
                                            <th className="text-left pb-2 font-medium">Клиент</th>
                                            <th className="text-left pb-2 font-medium">Статус</th>
                                            <th className="text-right pb-2 font-medium">Бюджет</th>
                                            <th className="text-right pb-2 font-medium">Вероят.</th>
                                            <th className="text-right pb-2 font-medium">Взвешенно</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {forecast.deals.map((deal: any, i: number) => (
                                            <tr key={i} className="border-b border-[#1a1d26] hover:bg-[#22262f]/50">
                                                <td className="py-2.5 text-white">{deal.name || deal.chatId.slice(0, 12)}</td>
                                                <td className="py-2.5">
                                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium" style={{ backgroundColor: (STATUS_COLORS[deal.status] || '#8b8fa3') + '20', color: STATUS_COLORS[deal.status] || '#8b8fa3' }}>
                                                        {STATUS_LABELS[deal.status] || deal.status}
                                                    </span>
                                                </td>
                                                <td className="py-2.5 text-right text-white font-medium">{deal.budget > 0 ? deal.budget.toLocaleString('ru-RU') + ' ₽' : '—'}</td>
                                                <td className="py-2.5 text-right">
                                                    <span className={deal.probability >= 50 ? 'text-green-400' : deal.probability >= 20 ? 'text-amber-400' : 'text-[#8b8fa3]'}>{deal.probability}%</span>
                                                </td>
                                                <td className="py-2.5 text-right text-blue-400 font-medium">{deal.weightedValue > 0 ? deal.weightedValue.toLocaleString('ru-RU') + ' ₽' : '—'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        {forecast.deals && forecast.deals.length === 0 && (
                            <div className="text-center py-6 text-[#8b8fa3] text-sm">Нет активных сделок с бюджетами. AI извлекает бюджеты из диалогов автоматически.</div>
                        )}
                    </div>
                </div>
            )}

            {/* ─── ROW: Avg Time + Export ─── */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="card">
                    <div className="card-header flex items-center gap-2">
                        <Clock size={18} className="text-[#f59e0b]" />
                        <h3 className="font-semibold text-white">Время в статусе</h3>
                    </div>
                    <div className="card-body">
                        {avgTimeData ? (
                            <>
                                {avgTimeData.bottleneck && avgTimeData.bottleneck.avgHours >= 12 && (
                                    <div className="mb-4 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-start gap-2 text-sm">
                                        <AlertTriangle size={14} className="text-amber-400 mt-0.5 shrink-0" />
                                        <span className="text-[#e4e6eb] text-xs">
                                            Лиды застревают в «{STATUS_LABELS[avgTimeData.bottleneck.status]}» на {fmtTime(avgTimeData.bottleneck.avgHours)}
                                        </span>
                                    </div>
                                )}
                                <AvgTimeChart data={avgTimeData.data} bottleneck={avgTimeData.bottleneck} />
                            </>
                        ) : <div className="text-center py-8 text-[#8b8fa3] text-sm">Загрузка...</div>}
                    </div>
                </div>

                <div className="card">
                    <div className="card-header flex items-center gap-2">
                        <Download size={18} className="text-[#3b82f6]" />
                        <h3 className="font-semibold text-white">Экспорт лидов</h3>
                    </div>
                    <div className="card-body">
                        <ExportPanel instanceId={currentInstanceId!} />
                    </div>
                </div>
            </div>
        </div>
    );
}
