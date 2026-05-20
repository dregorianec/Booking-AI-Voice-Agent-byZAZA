import { useEffect, useState } from 'react';
import { useInstance } from '../context/InstanceContext';
import { getStats } from '../api';
import { Users, MessageCircle, CalendarCheck, TrendingUp, AlertCircle } from 'lucide-react';

interface Stats {
    activeLeads: number;
    messagesToday: number;
    booked: number;
    conversion: number;
    totalClients: number;
    pipeline?: {
        new: number;
        qualified: number;
        audit: number;
        offer: number;
        booked: number;
        junk: number;
    };
    dynamics?: {
        date: string;
        leads: number;
    }[];
}

export default function Dashboard() {
    const { instances, currentInstanceId } = useInstance();
    const currentInstance = instances.find(i => i.id === currentInstanceId);
    const [stats, setStats] = useState<Stats | null>(null);

    useEffect(() => {
        if (!currentInstanceId) return;
        let cancelled = false;
        const fetchStats = async () => {
            try {
                const data = await getStats(currentInstanceId);
                if (!cancelled && data.success) {
                    setStats(data.stats);
                }
            } catch (e) {
                console.error('Failed to fetch stats', e);
            }
        };
        fetchStats();
        const interval = setInterval(fetchStats, 30000);
        return () => { cancelled = true; clearInterval(interval); };
    }, [currentInstanceId]);

    if (!currentInstance) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-center">
                <div className="w-20 h-20 bg-neu-surface rounded-2xl flex items-center justify-center mb-4 shadow-neu-raised">
                    <AlertCircle size={40} className="text-neu-muted" />
                </div>
                <h2 className="text-xl font-bold text-neu-text mb-2">Нет активного бизнеса</h2>
                <p className="text-neu-muted mb-4">Создайте первый бизнес в разделе «Бизнесы»</p>
            </div>
        );
    }

    return (
        <div className="max-w-6xl mx-auto">
            <div className="mb-8">
                <h1 className="text-2xl font-bold text-neu-text">Дашборд</h1>
                <p className="text-neu-muted mt-1">Бизнес: <span className="text-accent font-medium">{currentInstance.name}</span></p>
            </div>

            {/* Stats Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5 mb-8">
                <StatCard icon={<Users size={22} />} label="Активные лиды" value={String(stats?.activeLeads ?? '—')} color="#00c2ff" />
                <StatCard icon={<MessageCircle size={22} />} label="Сообщений сегодня" value={String(stats?.messagesToday ?? '—')} color="#3b82f6" />
                <StatCard icon={<CalendarCheck size={22} />} label="Записи" value={String(stats?.booked ?? '—')} color="#f59e0b" />
                <StatCard icon={<TrendingUp size={22} />} label="Конверсия" value={stats ? `${stats.conversion}%` : '—'} color="#6c5ce7" />
            </div>

            {/* Charts Area */}
            {stats?.pipeline && stats?.dynamics && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-8">
                    {/* Funnel */}
                    <div className="card">
                        <div className="card-header">
                            <h3 className="font-semibold text-neu-text">Воронка продаж</h3>
                        </div>
                        <div className="card-body">
                            <div className="space-y-4">
                                <FunnelStep label="Новые лиды" value={stats.pipeline.new} total={stats.totalClients || 1} color="#3b82f6" />
                                <FunnelStep label="Квалифицированные" value={stats.pipeline.qualified} total={stats.totalClients || 1} color="#8b5cf6" />
                                <FunnelStep label="В работе (Аудит)" value={stats.pipeline.audit} total={stats.totalClients || 1} color="#f59e0b" />
                                <FunnelStep label="Отправлено КП" value={stats.pipeline.offer} total={stats.totalClients || 1} color="#f97316" />
                                <FunnelStep label="Успешно (Записи)" value={stats.pipeline.booked} total={stats.totalClients || 1} color="#22c55e" />
                                <div className="pt-2 mt-2" style={{ borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                                    <FunnelStep label="Отказ / Спам" value={stats.pipeline.junk} total={stats.totalClients || 1} color="#ef4444" isDimmed />
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Dynamics Chart */}
                    <div className="card">
                        <div className="card-header">
                            <h3 className="font-semibold text-neu-text">Динамика заявок (7 дней)</h3>
                        </div>
                        <div className="card-body flex items-end justify-between h-64 gap-2 pt-8 pb-2">
                            {stats.dynamics.map((day, i) => {
                                const maxLeads = Math.max(...stats.dynamics!.map(d => d.leads), 1);
                                const heightPercentage = (day.leads / maxLeads) * 100;

                                return (
                                    <div key={i} className="flex flex-col items-center flex-1 h-full justify-end group">
                                        <div className="w-full max-w-[40px] rounded-t-lg transition-all duration-300 group-hover:shadow-accent-glow"
                                            style={{
                                                height: `${heightPercentage}%`,
                                                minHeight: '4px',
                                                background: `linear-gradient(180deg, rgba(0,194,255,0.4) 0%, rgba(0,194,255,0.1) 100%)`,
                                                borderTop: '2px solid #00c2ff',
                                                position: 'relative'
                                            }}>
                                            <span className="absolute -top-6 left-1/2 -translate-x-1/2 text-xs font-bold text-neu-text opacity-0 group-hover:opacity-100 transition-opacity">
                                                {day.leads}
                                            </span>
                                        </div>
                                        <span className="text-[10px] text-neu-muted mt-3 whitespace-nowrap">{day.date}</span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}

            {/* Quick Info */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="card">
                    <div className="card-header">
                        <h3 className="font-semibold text-neu-text">Статус интеграций</h3>
                    </div>
                    <div className="card-body space-y-3">
                        <IntegrationRow
                            name="WhatsApp (Green API)"
                            status={currentInstance.greenApiInstance && currentInstance.greenApiToken ? 'connected' : 'not_configured'}
                        />
                        <IntegrationRow
                            name="AI Провайдер"
                            status={currentInstance.yandexGptKey ? 'connected' : 'not_configured'}
                        />
                        <IntegrationRow
                            name="YClients"
                            status={currentInstance.yclientsLink ? 'connected' : 'not_configured'}
                        />
                        <IntegrationRow
                            name="CRM Синхронизация"
                            status={
                                (currentInstance.crmIntegration === 'amocrm' && currentInstance.amoCrmAccessToken && currentInstance.amoCrmDomain) ||
                                    (currentInstance.crmIntegration === 'bitrix24' && currentInstance.bitrix24WebhookUrl)
                                    ? 'connected' : 'not_configured'
                            }
                        />
                        <IntegrationRow
                            name="Telegram Bot"
                            status={currentInstance.telegramBotToken ? 'connected' : 'not_configured'}
                        />
                        <IntegrationRow
                            name="Email (SMTP)"
                            status={currentInstance.emailSmtpHost && currentInstance.emailSmtpUser ? 'connected' : 'not_configured'}
                        />
                    </div>
                </div>

                <div className="card">
                    <div className="card-header">
                        <h3 className="font-semibold text-neu-text">Быстрые действия</h3>
                    </div>
                    <div className="card-body space-y-3">
                        <a href="/simulator" className="flex items-center gap-3 p-3 rounded-xl bg-neu-surface-2 shadow-neu-raised-sm hover:shadow-neu-hover transition-all duration-300 group">
                            <div className="w-10 h-10 rounded-xl bg-accent/10 flex items-center justify-center text-accent shadow-neu-inset-sm">💬</div>
                            <div>
                                <p className="text-sm font-medium text-neu-text group-hover:text-accent transition-colors">Тест-чат</p>
                                <p className="text-xs text-neu-muted">Проверить бота в симуляторе</p>
                            </div>
                        </a>
                        <a href="/integrations" className="flex items-center gap-3 p-3 rounded-xl bg-neu-surface-2 shadow-neu-raised-sm hover:shadow-neu-hover transition-all duration-300 group">
                            <div className="w-10 h-10 rounded-xl bg-accent-2/10 flex items-center justify-center text-accent-2 shadow-neu-inset-sm">⚙️</div>
                            <div>
                                <p className="text-sm font-medium text-neu-text group-hover:text-accent-2 transition-colors">Настроить AI</p>
                                <p className="text-xs text-neu-muted">Промпт, провайдер, температура</p>
                            </div>
                        </a>
                    </div>
                </div>
            </div>
        </div>
    );
}

function StatCard({ icon, label, value, color }: { icon: React.ReactNode, label: string, value: string, color: string }) {
    return (
        <div className="card p-5 hover:shadow-neu-hover transition-all duration-300">
            <div className="flex items-center justify-between mb-3">
                <div className="w-11 h-11 rounded-xl flex items-center justify-center shadow-neu-inset-sm"
                    style={{ backgroundColor: color + '12', color }}>
                    {icon}
                </div>
            </div>
            <p className="text-2xl font-bold text-neu-text">{value}</p>
            <p className="text-sm text-neu-muted mt-1">{label}</p>
        </div>
    );
}

function IntegrationRow({ name, status }: { name: string, status: 'connected' | 'not_configured' }) {
    return (
        <div className="flex items-center justify-between py-2">
            <span className="text-sm text-neu-text">{name}</span>
            {status === 'connected' ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full shadow-neu-raised-sm"
                    style={{ color: '#22c55e', background: 'rgba(34,197,94,0.08)' }}>
                    <span className="w-1.5 h-1.5 rounded-full bg-green-500"></span> Подключено
                </span>
            ) : (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full shadow-neu-raised-sm"
                    style={{ color: '#f59e0b', background: 'rgba(245,158,11,0.08)' }}>
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Не настроено
                </span>
            )}
        </div>
    );
}

function FunnelStep({ label, value, total, color, isDimmed }: { label: string, value: number, total: number, color: string, isDimmed?: boolean }) {
    const percentage = total > 0 ? (value / total) * 100 : 0;

    return (
        <div className={`space-y-1.5 ${isDimmed ? 'opacity-60' : ''}`}>
            <div className="flex justify-between text-sm">
                <span className="text-neu-text">{label}</span>
                <span className="font-medium text-neu-text">{value}</span>
            </div>
            <div className="w-full h-2 bg-neu-base rounded-full overflow-hidden shadow-neu-inset-sm"
                style={{ boxShadow: 'inset 2px 2px 4px rgba(0,0,0,0.4), inset -2px -2px 4px rgba(255,255,255,0.03)' }}>
                <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{ width: `${percentage}%`, backgroundColor: color, boxShadow: `0 0 8px ${color}40` }}
                />
            </div>
        </div>
    );
}
