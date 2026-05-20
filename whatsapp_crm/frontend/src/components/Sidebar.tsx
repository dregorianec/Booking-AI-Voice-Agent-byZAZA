import { NavLink } from 'react-router-dom';
import { LayoutDashboard, Settings, MessageSquare, Building2, Workflow, BarChart2, Zap, Radio, Users, BookOpen } from 'lucide-react';
import { useInstance } from '../context/InstanceContext';

export default function Sidebar() {
    const { instances, currentInstanceId, setInstanceId } = useInstance();

    return (
        <aside className="w-64 bg-neu-surface flex flex-col h-screen shadow-neu-raised-lg"
            style={{ borderRadius: '0 20px 20px 0' }}>
            {/* Logo */}
            <div className="p-5 flex items-center gap-3" style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                <div className="w-10 h-10 rounded-2xl flex items-center justify-center text-white font-bold text-lg shadow-neu-raised-sm bg-neu-surface-2"
                    style={{ boxShadow: '4px 4px 8px rgba(0,0,0,0.5), -4px -4px 8px rgba(255,255,255,0.05), 0 0 12px rgba(0,194,255,0.2)' }}>
                    <span className="text-accent">W</span>
                </div>
                <div>
                    <span className="font-bold text-lg text-neu-text block leading-tight">WhatsApp CRM</span>
                    <span className="text-[10px] text-neu-muted font-medium tracking-wider uppercase">Админ Панель</span>
                </div>
            </div>

            {/* Instance Selector */}
            <div className="p-4" style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                <label className="text-[10px] font-semibold text-neu-muted uppercase tracking-wider mb-2 block">
                    Текущий бизнес
                </label>
                <select
                    className="w-full p-2.5 rounded-xl bg-neu-base text-neu-text focus:ring-2 focus:ring-accent/30 outline-none text-sm shadow-neu-inset-sm transition-all duration-300 border border-transparent focus:border-accent/30"
                    value={currentInstanceId || ''}
                    onChange={(e) => setInstanceId(Number(e.target.value))}
                >
                    {instances.map(inst => (
                        <option key={inst.id} value={inst.id}>{inst.name}</option>
                    ))}
                    {instances.length === 0 && <option value="">Нет бизнесов</option>}
                </select>
            </div>

            {/* Navigation */}
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
                <p className="text-[10px] font-semibold text-neu-muted uppercase tracking-wider px-3 mb-2">Меню</p>
                <NavItem to="/" icon={<LayoutDashboard size={18} />} label="Дашборд" />
                <NavItem to="/leads" icon={<Workflow size={18} />} label="Лиды (Канбан)" />
                <NavItem to="/all-leads" icon={<Users size={18} />} label="Все лиды" />
                <NavItem to="/conversations" icon={<MessageSquare size={18} />} label="Диалоги" />
                <NavItem to="/analytics" icon={<BarChart2 size={18} />} label="Аналитика" />
                <NavItem to="/triggers" icon={<Zap size={18} />} label="Триггеры" />
                <NavItem to="/knowledge-base" icon={<BookOpen size={18} />} label="База знаний" />
                <NavItem to="/channels" icon={<Radio size={18} />} label="Каналы" />
                <NavItem to="/simulator" icon={<MessageSquare size={18} />} label="Симулятор" />
                <NavItem to="/integrations" icon={<Settings size={18} />} label="Настройки" />
                <div className="pt-3 mt-3" style={{ borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                    <p className="text-[10px] font-semibold text-neu-muted uppercase tracking-wider px-3 mb-2">Управление</p>
                    <NavItem to="/instances" icon={<Building2 size={18} />} label="Бизнесы" />
                </div>
            </nav>

            {/* Footer */}
            <div className="p-4" style={{ borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                <div className="flex items-center gap-2">
                    <div className="w-2 h-2 rounded-full bg-accent animate-neu-pulse"></div>
                    <span className="text-xs text-neu-muted">Сервер активен</span>
                </div>
            </div>
        </aside>
    );
}

function NavItem({ to, icon, label }: { to: string, icon: React.ReactNode, label: string }) {
    return (
        <NavLink
            to={to}
            end={to === '/'}
            className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-300 text-sm ${isActive
                    ? 'bg-accent/10 text-accent font-semibold shadow-neu-inset-sm'
                    : 'text-neu-muted hover:bg-neu-surface-2 hover:text-neu-text hover:shadow-neu-raised-sm'
                }`
            }
        >
            {icon}
            <span>{label}</span>
        </NavLink>
    );
}
