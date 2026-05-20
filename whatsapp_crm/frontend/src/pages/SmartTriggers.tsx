import { useState, useEffect } from 'react';
import { useInstance } from '../context/InstanceContext';
import { getTriggers, createTrigger, updateTrigger, deleteTrigger, getTriggerLog, getSequences, createSequence, deleteSequence, getSequenceSteps, addSequenceStep, deleteSequenceStep } from '../api';
import { Zap, Plus, Trash2, Clock, AlertCircle, Loader2, ChevronDown, ChevronUp, ListOrdered, ArrowRight, X, Check, Info, Eye, EyeOff } from 'lucide-react';

// =============================================
// Constants
// =============================================

const TRIGGER_TYPES = [
    { id: 'silence',       label: 'Клиент молчит',       icon: '🔇', desc: 'Клиент перестал писать на N часов',        color: '#f59e0b' },
    { id: 'keyword',       label: 'Ключевое слово',      icon: '🔑', desc: 'Клиент написал определённое слово/фразу',  color: '#8b5cf6' },
    { id: 'status_change', label: 'Смена статуса',        icon: '🔄', desc: 'Лид перешёл в нужный статус',             color: '#3b82f6' },
    { id: 'new_lead',      label: 'Новый лид',           icon: '🆕', desc: 'Появился новый клиент',                    color: '#22c55e' },
    { id: 'time_based',    label: 'По расписанию',        icon: '⏰', desc: 'Каждый день в определённый час',           color: '#06b6d4' },
    { id: 'sentiment',     label: 'Плохое настроение',    icon: '😞', desc: 'Настроение клиента ниже порога',           color: '#ef4444' },
];

const ACTION_TYPES = [
    { id: 'send_message',   label: 'Отправить сообщение',  icon: '💬', desc: 'Бот напишет клиенту' },
    { id: 'change_status',  label: 'Сменить статус',       icon: '🔄', desc: 'Перевести лид в другой статус' },
    { id: 'notify_manager', label: 'Уведомить менеджера',  icon: '🔔', desc: 'Push-уведомление менеджеру' },
    { id: 'start_sequence', label: 'Запустить цепочку',    icon: '📋', desc: 'Добавить клиента в автоматическую серию' },
    { id: 'send_offer',     label: 'Сгенерировать КП',     icon: '🎁', desc: 'AI создаст персональное предложение' },
];

const LEAD_STATUSES = [
    { id: 'new',       label: 'Новый',         color: '#3b82f6' },
    { id: 'qualified', label: 'Квалификация',   color: '#8b5cf6' },
    { id: 'audit',     label: 'Аудит',          color: '#06b6d4' },
    { id: 'offer',     label: 'КП отправлено',  color: '#f59e0b' },
    { id: 'booked',    label: 'Записан',        color: '#22c55e' },
    { id: 'junk',      label: 'Отказ',          color: '#ef4444' },
];

const DAY_NAMES = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

// =============================================
// Types
// =============================================

interface Trigger {
    id: number; instanceId: number; name: string; isActive: number; triggerType: string;
    conditions: string; actionType: string; actionData: string; priority: number;
    maxExecutions: number; cooldownMinutes: number; createdAt: string;
}
interface Sequence { id: number; instanceId: number; name: string; description: string; isActive: number; createdAt: string; }
interface SequenceStep { id: number; sequenceId: number; stepOrder: number; delayMinutes: number; messageTemplate: string; useAiPersonalization: number; }

// --- Visual form state (not JSON!) ---
interface ConditionForm {
    silenceHours: number;
    statuses: string[];
    targetStatus: string;
    keywords: string[];
    keywordInput: string;
    hour: number;
    days: number[];
    sentimentThreshold: number;
}
interface ActionForm {
    message: string;
    status: string;
    sequenceId: number;
}

const defaultCondition = (): ConditionForm => ({
    silenceHours: 24, statuses: [], targetStatus: 'qualified', keywords: [], keywordInput: '',
    hour: 10, days: [1, 2, 3, 4, 5], sentimentThreshold: 30,
});
const defaultAction = (): ActionForm => ({ message: '', status: 'qualified', sequenceId: 0 });

// =============================================
// Helper: parse saved trigger data for human-friendly display
// =============================================
function parseTriggerConditions(type: string, raw: string): string {
    try {
        const c = typeof raw === 'string' ? JSON.parse(raw) : raw;
        switch (type) {
            case 'silence': {
                const h = c.silenceHours || '?';
                const sts = c.statuses?.length ? c.statuses.map((s: string) => LEAD_STATUSES.find(l => l.id === s)?.label || s).join(', ') : 'все';
                return `Молчит ${h}ч · Статусы: ${sts}`;
            }
            case 'keyword': return `Слова: ${(c.keywords || []).join(', ')}`;
            case 'status_change': return `При переходе в «${LEAD_STATUSES.find(l => l.id === c.targetStatus)?.label || c.targetStatus}»`;
            case 'new_lead': return 'При появлении нового лида';
            case 'time_based': {
                const ds = (c.days || []).map((d: number) => DAY_NAMES[d]).join(', ');
                return `Каждый ${ds} в ${c.hour || 0}:00`;
            }
            case 'sentiment': return `Sentiment < ${c.threshold || 30}%`;
            default: return '';
        }
    } catch { return ''; }
}

function parseTriggerAction(type: string, raw: string): string {
    try {
        const a = typeof raw === 'string' ? JSON.parse(raw) : raw;
        switch (type) {
            case 'send_message': return a.message ? `«${a.message.substring(0, 60)}${a.message.length > 60 ? '...' : ''}»` : '';
            case 'change_status': return `→ ${LEAD_STATUSES.find(l => l.id === a.status)?.label || a.status}`;
            case 'notify_manager': return 'Push менеджеру';
            case 'start_sequence': return `Цепочка #${a.sequenceId}`;
            case 'send_offer': return 'AI генерирует КП';
            default: return '';
        }
    } catch { return ''; }
}

// =============================================
// Main Component
// =============================================

export default function SmartTriggers() {
    const { currentInstanceId } = useInstance();
    const [triggers, setTriggers] = useState<Trigger[]>([]);
    const [sequences, setSequences] = useState<Sequence[]>([]);
    const [log, setLog] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [tab, setTab] = useState<'triggers' | 'sequences' | 'log'>('triggers');

    // --- Trigger wizard state ---
    const [wizardOpen, setWizardOpen] = useState(false);
    const [wizardStep, setWizardStep] = useState(0); // 0=event, 1=condition, 2=action, 3=settings
    const [triggerName, setTriggerName] = useState('');
    const [triggerType, setTriggerType] = useState('silence');
    const [actionType, setActionType] = useState('send_message');
    const [cond, setCond] = useState<ConditionForm>(defaultCondition());
    const [act, setAct] = useState<ActionForm>(defaultAction());
    const [cooldownMinutes, setCooldownMinutes] = useState(60);
    const [maxExecutions, setMaxExecutions] = useState(0);
    const [creating, setCreating] = useState(false);

    // --- Sequence state ---
    const [showSeqForm, setShowSeqForm] = useState(false);
    const [seqForm, setSeqForm] = useState({ name: '', description: '' });
    const [expandedSeq, setExpandedSeq] = useState<number | null>(null);
    const [seqSteps, setSeqSteps] = useState<Record<number, SequenceStep[]>>({});
    const [newStep, setNewStep] = useState({ messageTemplate: '', delayMinutes: 60, useAiPersonalization: false });

    useEffect(() => { if (currentInstanceId) loadData(); }, [currentInstanceId]);

    // --- Data loading ---
    const loadData = async () => {
        if (!currentInstanceId) return;
        setLoading(true);
        try {
            const [tRes, sRes, lRes] = await Promise.all([
                getTriggers(currentInstanceId), getSequences(currentInstanceId), getTriggerLog(currentInstanceId),
            ]);
            if (tRes.success) setTriggers(tRes.triggers || []);
            if (sRes.success) setSequences(sRes.sequences || []);
            if (lRes.success) setLog(lRes.log || []);
        } catch (e) { console.error(e); }
        setLoading(false);
    };

    // --- Wizard: build JSON from visual form & create ---
    const openWizard = () => {
        setWizardOpen(true); setWizardStep(0);
        setTriggerName(''); setTriggerType('silence'); setActionType('send_message');
        setCond(defaultCondition()); setAct(defaultAction());
        setCooldownMinutes(60); setMaxExecutions(0);
    };

    const buildConditionsJSON = (): any => {
        switch (triggerType) {
            case 'silence': return { silenceHours: cond.silenceHours, statuses: cond.statuses.length > 0 ? cond.statuses : null };
            case 'keyword': return { keywords: cond.keywords };
            case 'status_change': return { targetStatus: cond.targetStatus };
            case 'new_lead': return {};
            case 'time_based': return { hour: cond.hour, days: cond.days };
            case 'sentiment': return { threshold: cond.sentimentThreshold / 100 };
            default: return {};
        }
    };

    const buildActionJSON = (): any => {
        switch (actionType) {
            case 'send_message': return { message: act.message };
            case 'change_status': return { status: act.status };
            case 'notify_manager': return {};
            case 'start_sequence': return { sequenceId: act.sequenceId };
            case 'send_offer': return {};
            default: return {};
        }
    };

    const autoName = (): string => {
        const tt = TRIGGER_TYPES.find(t => t.id === triggerType);
        const at = ACTION_TYPES.find(a => a.id === actionType);
        return `${tt?.label || triggerType} → ${at?.label || actionType}`;
    };

    const handleCreateTrigger = async () => {
        if (!currentInstanceId) return;
        setCreating(true);
        const name = triggerName.trim() || autoName();
        try {
            const res = await createTrigger(currentInstanceId, {
                name, triggerType, actionType,
                conditions: buildConditionsJSON(), actionData: buildActionJSON(),
                cooldownMinutes, maxExecutions, priority: 0,
            });
            if (res.success) {
                setTriggers(prev => [...prev, res.trigger]);
                setWizardOpen(false);
            }
        } catch (e) { console.error(e); }
        setCreating(false);
    };

    const handleToggleTrigger = async (trigger: Trigger) => {
        if (!currentInstanceId) return;
        const v = trigger.isActive ? 0 : 1;
        const res = await updateTrigger(currentInstanceId, trigger.id, { isActive: v });
        if (res.success) setTriggers(prev => prev.map(t => t.id === trigger.id ? { ...t, isActive: v } : t));
    };

    const handleDeleteTrigger = async (id: number) => {
        if (!currentInstanceId || !confirm('Удалить этот триггер?')) return;
        const res = await deleteTrigger(currentInstanceId, id);
        if (res.success) setTriggers(prev => prev.filter(t => t.id !== id));
    };

    // --- Sequences ---
    const handleCreateSequence = async () => {
        if (!currentInstanceId || !seqForm.name) return;
        const res = await createSequence(currentInstanceId, seqForm);
        if (res.success) { setSequences(prev => [...prev, res.sequence]); setShowSeqForm(false); setSeqForm({ name: '', description: '' }); }
    };
    const handleDeleteSequence = async (id: number) => {
        if (!currentInstanceId || !confirm('Удалить цепочку?')) return;
        const res = await deleteSequence(currentInstanceId, id);
        if (res.success) setSequences(prev => prev.filter(s => s.id !== id));
    };
    const loadSteps = async (seqId: number) => {
        if (!currentInstanceId) return;
        const res = await getSequenceSteps(currentInstanceId, seqId);
        if (res.success) setSeqSteps(prev => ({ ...prev, [seqId]: res.steps || [] }));
    };
    const handleAddStep = async (seqId: number) => {
        if (!currentInstanceId || !newStep.messageTemplate) return;
        const res = await addSequenceStep(currentInstanceId, seqId, { ...newStep, useAiPersonalization: newStep.useAiPersonalization ? 1 : 0 });
        if (res.success) { await loadSteps(seqId); setNewStep({ messageTemplate: '', delayMinutes: 60, useAiPersonalization: false }); }
    };
    const handleDeleteStep = async (seqId: number, stepId: number) => {
        if (!currentInstanceId) return;
        await deleteSequenceStep(currentInstanceId, seqId, stepId);
        await loadSteps(seqId);
    };

    // --- Guard ---
    if (!currentInstanceId) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-center">
                <AlertCircle size={40} className="text-[#8b8fa3] mb-4" />
                <h2 className="text-xl font-bold text-white mb-2">Выберите бизнес</h2>
            </div>
        );
    }

    // =============================================
    // Render
    // =============================================
    return (
        <div className="max-w-5xl mx-auto pb-10">
            {/* Header */}
            <div className="mb-6">
                <h1 className="text-2xl font-bold text-white flex items-center gap-3">
                    <Zap size={28} className="text-amber-400" />
                    Автоматизация
                </h1>
                <p className="text-[#8b8fa3] mt-1 text-sm">Триггеры срабатывают на события, цепочки отправляют серию сообщений</p>
            </div>

            {/* Tabs */}
            <div className="flex gap-2 mb-6">
                {([['triggers', '⚡ Триггеры'], ['sequences', '📋 Цепочки'], ['log', '📜 История']] as const).map(([key, label]) => (
                    <button key={key} onClick={() => setTab(key as any)}
                        className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${tab === key ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30' : 'bg-[#22262f] text-[#8b8fa3] border border-[#2a2e3a] hover:text-white'}`}>
                        {label}
                    </button>
                ))}
            </div>

            {loading && <div className="flex justify-center py-12"><Loader2 size={28} className="animate-spin text-amber-400" /></div>}

            {/* ===== TRIGGERS TAB ===== */}
            {!loading && tab === 'triggers' && (
                <div>
                    <div className="flex justify-between items-center mb-4">
                        <span className="text-sm text-[#8b8fa3]">{triggers.length} триггер(ов)</span>
                        <button onClick={openWizard} className="flex items-center gap-2 px-4 py-2 bg-amber-500/10 text-amber-400 rounded-lg hover:bg-amber-500/20 border border-amber-500/20 text-sm font-medium">
                            <Plus size={16} /> Новый триггер
                        </button>
                    </div>

                    {/* Trigger cards */}
                    <div className="space-y-3">
                        {triggers.map(trigger => {
                            const tt = TRIGGER_TYPES.find(t => t.id === trigger.triggerType);
                            const at = ACTION_TYPES.find(a => a.id === trigger.actionType);
                            const condText = parseTriggerConditions(trigger.triggerType, trigger.conditions);
                            const actText = parseTriggerAction(trigger.actionType, trigger.actionData);
                            return (
                                <div key={trigger.id} className={`card overflow-hidden transition-opacity ${trigger.isActive ? '' : 'opacity-50'}`}>
                                    <div className="card-body">
                                        <div className="flex items-start gap-4">
                                            {/* Icon */}
                                            <div className="w-11 h-11 rounded-xl flex items-center justify-center text-xl flex-shrink-0"
                                                style={{ backgroundColor: (tt?.color || '#f59e0b') + '18' }}>
                                                {tt?.icon || '⚡'}
                                            </div>
                                            {/* Info */}
                                            <div className="flex-1 min-w-0">
                                                <div className="flex items-center gap-2 mb-1">
                                                    <h3 className="text-white font-semibold text-sm truncate">{trigger.name}</h3>
                                                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${trigger.isActive ? 'bg-green-500/15 text-green-400' : 'bg-[#2a2e3a] text-[#6b6f80]'}`}>
                                                        {trigger.isActive ? 'Вкл' : 'Выкл'}
                                                    </span>
                                                </div>
                                                {/* Visual pipeline */}
                                                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                                    <span className="px-2 py-0.5 rounded-md bg-[#22262f] text-[#c4c7d0] border border-[#2a2e3a]">
                                                        {tt?.icon} {condText || tt?.label}
                                                    </span>
                                                    <ArrowRight size={12} className="text-[#6b6f80]" />
                                                    <span className="px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-300 border border-amber-500/20">
                                                        {at?.icon} {actText || at?.label}
                                                    </span>
                                                </div>
                                                {/* Meta */}
                                                {trigger.cooldownMinutes > 0 && (
                                                    <p className="text-[10px] text-[#6b6f80] mt-1.5 flex items-center gap-1">
                                                        <Clock size={10} />
                                                        Не чаще 1 раза в {trigger.cooldownMinutes >= 60 ? `${Math.round(trigger.cooldownMinutes / 60)}ч` : `${trigger.cooldownMinutes}мин`}
                                                        {trigger.maxExecutions > 0 && <span> · макс. {trigger.maxExecutions} раз</span>}
                                                    </p>
                                                )}
                                            </div>
                                            {/* Actions */}
                                            <div className="flex items-center gap-1 flex-shrink-0">
                                                <button onClick={() => handleToggleTrigger(trigger)} className="p-2 hover:bg-[#2a2e3a] rounded-lg transition-colors" title={trigger.isActive ? 'Выключить' : 'Включить'}>
                                                    {trigger.isActive ? <Eye size={16} className="text-green-400" /> : <EyeOff size={16} className="text-[#6b6f80]" />}
                                                </button>
                                                <button onClick={() => handleDeleteTrigger(trigger.id)} className="p-2 hover:bg-red-500/10 rounded-lg transition-colors text-[#6b6f80] hover:text-red-400">
                                                    <Trash2 size={16} />
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                        {triggers.length === 0 && !wizardOpen && (
                            <div className="text-center py-16 border-2 border-dashed border-[#2a2e3a] rounded-xl">
                                <Zap size={40} className="mx-auto text-[#3a3e4a] mb-3" />
                                <h3 className="text-white font-semibold mb-1">Нет триггеров</h3>
                                <p className="text-sm text-[#8b8fa3] mb-4">Создайте первый триггер — бот будет автоматически реагировать на события</p>
                                <button onClick={openWizard} className="inline-flex items-center gap-2 px-5 py-2.5 bg-amber-500/10 text-amber-400 rounded-xl hover:bg-amber-500/20 border border-amber-500/20 text-sm font-medium">
                                    <Plus size={16} /> Создать триггер
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* ===== WIZARD MODAL ===== */}
            {wizardOpen && (
                <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4" onClick={() => setWizardOpen(false)}>
                    <div className="bg-[#1a1d27] rounded-2xl border border-[#2a2e3a] w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl" onClick={e => e.stopPropagation()}>
                        {/* Wizard header */}
                        <div className="flex items-center justify-between px-6 py-4 border-b border-[#2a2e3a]">
                            <div>
                                <h2 className="text-lg font-bold text-white">Новый триггер</h2>
                                <p className="text-xs text-[#8b8fa3]">Шаг {wizardStep + 1} из 4</p>
                            </div>
                            <button onClick={() => setWizardOpen(false)} className="p-2 hover:bg-[#22262f] rounded-lg text-[#8b8fa3] hover:text-white"><X size={18} /></button>
                        </div>

                        {/* Progress */}
                        <div className="px-6 pt-4 pb-2">
                            <div className="flex gap-1">
                                {['Событие', 'Условия', 'Действие', 'Финал'].map((s, i) => (
                                    <div key={i} className="flex-1">
                                        <div className={`h-1.5 rounded-full transition-all ${i <= wizardStep ? 'bg-amber-400' : 'bg-[#2a2e3a]'}`} />
                                        <p className={`text-[10px] mt-1 ${i <= wizardStep ? 'text-amber-400' : 'text-[#6b6f80]'}`}>{s}</p>
                                    </div>
                                ))}
                            </div>
                        </div>

                        <div className="px-6 py-5">
                            {/* STEP 0: Choose trigger type */}
                            {wizardStep === 0 && (
                                <div>
                                    <h3 className="text-white font-semibold mb-1">Когда это должно сработать?</h3>
                                    <p className="text-xs text-[#8b8fa3] mb-4">Выберите событие, которое запустит автоматическое действие</p>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        {TRIGGER_TYPES.map(t => (
                                            <button key={t.id} onClick={() => setTriggerType(t.id)}
                                                className={`flex items-start gap-3 p-4 rounded-xl border text-left transition-all ${triggerType === t.id ? 'border-amber-500/50 bg-amber-500/5' : 'border-[#2a2e3a] bg-[#22262f] hover:border-[#3a3e4a]'}`}>
                                                <span className="text-2xl">{t.icon}</span>
                                                <div>
                                                    <p className={`font-medium text-sm ${triggerType === t.id ? 'text-amber-400' : 'text-white'}`}>{t.label}</p>
                                                    <p className="text-[11px] text-[#8b8fa3] mt-0.5">{t.desc}</p>
                                                </div>
                                                {triggerType === t.id && <Check size={16} className="text-amber-400 ml-auto mt-1 flex-shrink-0" />}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* STEP 1: Conditions (visual!) */}
                            {wizardStep === 1 && (
                                <div>
                                    <h3 className="text-white font-semibold mb-1">Настройте условия</h3>
                                    <p className="text-xs text-[#8b8fa3] mb-5">Уточните, при каких именно обстоятельствах сработает триггер</p>

                                    {triggerType === 'silence' && (
                                        <div className="space-y-5">
                                            <div>
                                                <label className="label">Сколько часов клиент молчит?</label>
                                                <div className="flex items-center gap-4">
                                                    <input type="range" min={1} max={168} value={cond.silenceHours}
                                                        onChange={e => setCond({ ...cond, silenceHours: Number(e.target.value) })}
                                                        className="flex-1 accent-amber-400" />
                                                    <div className="w-20 text-center">
                                                        <span className="text-2xl font-bold text-amber-400">{cond.silenceHours}</span>
                                                        <span className="text-xs text-[#8b8fa3] ml-1">ч</span>
                                                    </div>
                                                </div>
                                                <div className="flex justify-between text-[10px] text-[#6b6f80] mt-1">
                                                    <span>1 час</span><span>1 день</span><span>3 дня</span><span>1 неделя</span>
                                                </div>
                                            </div>
                                            <div>
                                                <label className="label">Только для лидов в статусах (необязательно)</label>
                                                <div className="flex flex-wrap gap-2 mt-1">
                                                    {LEAD_STATUSES.map(s => {
                                                        const sel = cond.statuses.includes(s.id);
                                                        return (
                                                            <button key={s.id} onClick={() => setCond({ ...cond, statuses: sel ? cond.statuses.filter(x => x !== s.id) : [...cond.statuses, s.id] })}
                                                                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ${sel ? 'border-amber-500/40 bg-amber-500/10 text-amber-300' : 'border-[#2a2e3a] bg-[#22262f] text-[#8b8fa3] hover:text-white'}`}>
                                                                <span className="w-2 h-2 rounded-full inline-block mr-1.5" style={{ backgroundColor: s.color }} />
                                                                {s.label}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                                <p className="text-[10px] text-[#6b6f80] mt-1.5">Если не выбрать — сработает для всех статусов</p>
                                            </div>
                                        </div>
                                    )}

                                    {triggerType === 'keyword' && (
                                        <div className="space-y-4">
                                            <div>
                                                <label className="label">Ключевые слова / фразы</label>
                                                <p className="text-[10px] text-[#6b6f80] mb-2">Триггер сработает если клиент напишет одно из этих слов</p>
                                                <div className="flex gap-2">
                                                    <input className="input flex-1" value={cond.keywordInput} placeholder="Введите слово и нажмите Enter или +"
                                                        onChange={e => setCond({ ...cond, keywordInput: e.target.value })}
                                                        onKeyDown={e => {
                                                            if (e.key === 'Enter' && cond.keywordInput.trim()) {
                                                                e.preventDefault();
                                                                setCond({ ...cond, keywords: [...cond.keywords, cond.keywordInput.trim()], keywordInput: '' });
                                                            }
                                                        }} />
                                                    <button onClick={() => { if (cond.keywordInput.trim()) setCond({ ...cond, keywords: [...cond.keywords, cond.keywordInput.trim()], keywordInput: '' }); }}
                                                        className="px-3 py-2 bg-amber-500/10 text-amber-400 rounded-lg border border-amber-500/20 hover:bg-amber-500/20" disabled={!cond.keywordInput.trim()}>
                                                        <Plus size={16} />
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="flex flex-wrap gap-2 min-h-[36px]">
                                                {cond.keywords.map((kw, i) => (
                                                    <span key={i} className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-500/15 text-purple-300 rounded-lg text-xs font-medium border border-purple-500/20">
                                                        🔑 {kw}
                                                        <button onClick={() => setCond({ ...cond, keywords: cond.keywords.filter((_, j) => j !== i) })} className="text-purple-400 hover:text-white"><X size={12} /></button>
                                                    </span>
                                                ))}
                                                {cond.keywords.length === 0 && <span className="text-xs text-[#6b6f80] italic">Добавьте хотя бы одно слово</span>}
                                            </div>
                                            <div className="bg-purple-500/5 border border-purple-500/15 rounded-xl px-4 py-3">
                                                <p className="text-xs text-purple-300/80">
                                                    <Info size={12} className="inline mr-1" />
                                                    Поиск нечувствителен к регистру. Например «цена» сработает и на «Цена» и на «ЦЕНА»
                                                </p>
                                            </div>
                                        </div>
                                    )}

                                    {triggerType === 'status_change' && (
                                        <div>
                                            <label className="label">Когда лид переходит в статус:</label>
                                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
                                                {LEAD_STATUSES.map(s => (
                                                    <button key={s.id} onClick={() => setCond({ ...cond, targetStatus: s.id })}
                                                        className={`flex items-center gap-2 p-3 rounded-xl border transition-all text-left ${cond.targetStatus === s.id ? 'border-amber-500/40 bg-amber-500/5' : 'border-[#2a2e3a] bg-[#22262f] hover:border-[#3a3e4a]'}`}>
                                                        <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: s.color }} />
                                                        <span className={`text-sm ${cond.targetStatus === s.id ? 'text-amber-300 font-medium' : 'text-white'}`}>{s.label}</span>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {triggerType === 'new_lead' && (
                                        <div className="bg-green-500/5 border border-green-500/15 rounded-xl px-5 py-6 text-center">
                                            <span className="text-4xl">🆕</span>
                                            <p className="text-white font-medium mt-3">Сработает при появлении нового клиента</p>
                                            <p className="text-xs text-[#8b8fa3] mt-1">Дополнительных настроек не требуется</p>
                                        </div>
                                    )}

                                    {triggerType === 'time_based' && (
                                        <div className="space-y-5">
                                            <div>
                                                <label className="label">В какой час отправлять? (по серверному времени)</label>
                                                <div className="flex items-center gap-4">
                                                    <input type="range" min={0} max={23} value={cond.hour}
                                                        onChange={e => setCond({ ...cond, hour: Number(e.target.value) })}
                                                        className="flex-1 accent-cyan-400" />
                                                    <div className="w-24 text-center bg-[#22262f] rounded-xl py-2 border border-[#2a2e3a]">
                                                        <span className="text-2xl font-bold text-cyan-400">{String(cond.hour).padStart(2, '0')}:00</span>
                                                    </div>
                                                </div>
                                            </div>
                                            <div>
                                                <label className="label">В какие дни?</label>
                                                <div className="flex gap-2 mt-1">
                                                    {DAY_NAMES.map((name, i) => {
                                                        const sel = cond.days.includes(i);
                                                        return (
                                                            <button key={i} onClick={() => setCond({ ...cond, days: sel ? cond.days.filter(d => d !== i) : [...cond.days, i] })}
                                                                className={`w-11 h-11 rounded-xl text-xs font-bold transition-all ${sel ? 'bg-cyan-500/20 text-cyan-400 border-cyan-500/30' : 'bg-[#22262f] text-[#6b6f80] border-[#2a2e3a]'} border`}>
                                                                {name}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                                <div className="flex gap-2 mt-2">
                                                    <button onClick={() => setCond({ ...cond, days: [1,2,3,4,5] })} className="text-[10px] text-cyan-400 hover:underline">Будни</button>
                                                    <button onClick={() => setCond({ ...cond, days: [0,6] })} className="text-[10px] text-cyan-400 hover:underline">Выходные</button>
                                                    <button onClick={() => setCond({ ...cond, days: [0,1,2,3,4,5,6] })} className="text-[10px] text-cyan-400 hover:underline">Каждый день</button>
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    {triggerType === 'sentiment' && (
                                        <div className="space-y-4">
                                            <div>
                                                <label className="label">Порог настроения клиента</label>
                                                <p className="text-[10px] text-[#6b6f80] mb-3">Триггер сработает если оценка настроения клиента опустится ниже этого значения</p>
                                                <div className="flex items-center gap-4">
                                                    <input type="range" min={5} max={80} value={cond.sentimentThreshold}
                                                        onChange={e => setCond({ ...cond, sentimentThreshold: Number(e.target.value) })}
                                                        className="flex-1 accent-red-400" />
                                                    <div className="w-20 text-center">
                                                        <span className="text-2xl font-bold text-red-400">{cond.sentimentThreshold}%</span>
                                                    </div>
                                                </div>
                                                <div className="flex justify-between text-[10px] text-[#6b6f80] mt-1">
                                                    <span>😡 Очень плохо</span><span>😐 Нейтрально</span><span>😊 Хорошо</span>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* STEP 2: Action (visual!) */}
                            {wizardStep === 2 && (
                                <div>
                                    <h3 className="text-white font-semibold mb-1">Что сделать?</h3>
                                    <p className="text-xs text-[#8b8fa3] mb-4">Выберите действие, которое выполнится при срабатывании</p>

                                    {/* Action type selector */}
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-5">
                                        {ACTION_TYPES.map(a => (
                                            <button key={a.id} onClick={() => setActionType(a.id)}
                                                className={`flex items-center gap-3 p-3 rounded-xl border transition-all text-left ${actionType === a.id ? 'border-amber-500/40 bg-amber-500/5' : 'border-[#2a2e3a] bg-[#22262f] hover:border-[#3a3e4a]'}`}>
                                                <span className="text-lg">{a.icon}</span>
                                                <div>
                                                    <p className={`text-sm font-medium ${actionType === a.id ? 'text-amber-300' : 'text-white'}`}>{a.label}</p>
                                                    <p className="text-[10px] text-[#8b8fa3]">{a.desc}</p>
                                                </div>
                                            </button>
                                        ))}
                                    </div>

                                    {/* Action-specific fields */}
                                    {actionType === 'send_message' && (
                                        <div className="space-y-3">
                                            <div>
                                                <label className="label">Текст сообщения</label>
                                                <textarea className="input h-28" value={act.message} onChange={e => setAct({ ...act, message: e.target.value })}
                                                    placeholder="Здравствуйте! Остались ли у вас вопросы? Буду рад помочь 😊" />
                                            </div>
                                            <div>
                                                <p className="text-[10px] text-[#8b8fa3] mb-1.5">Вставить переменную:</p>
                                                <div className="flex gap-2">
                                                    {[{ tag: '{clientName}', label: 'Имя клиента' }].map(v => (
                                                        <button key={v.tag} onClick={() => setAct({ ...act, message: act.message + v.tag })}
                                                            className="px-2.5 py-1 bg-[#22262f] border border-[#2a2e3a] rounded-lg text-[11px] text-[#8b8fa3] hover:text-white hover:border-amber-500/30 transition-all font-mono">
                                                            {v.tag} <span className="text-[#6b6f80] ml-1 font-sans">{v.label}</span>
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                            {/* Message templates */}
                                            <div>
                                                <p className="text-[10px] text-[#8b8fa3] mb-1.5">Или выберите готовый шаблон:</p>
                                                <div className="flex flex-wrap gap-1.5">
                                                    {[
                                                        'Здравствуйте, {clientName}! Остались ли у вас вопросы? 😊',
                                                        'Добрый день! Мы подготовили для вас специальное предложение. Интересно?',
                                                        'Привет! Заметили, что вы давно не заходили. Может, есть вопросы?',
                                                        '{clientName}, напоминаем — у нас есть свободные слоты на этой неделе! 📅',
                                                    ].map((tpl, i) => (
                                                        <button key={i} onClick={() => setAct({ ...act, message: tpl })}
                                                            className="px-2.5 py-1.5 bg-[#22262f] border border-[#2a2e3a] rounded-lg text-[11px] text-[#8b8fa3] hover:text-white hover:border-amber-500/30 transition-all text-left">
                                                            {tpl.substring(0, 50)}...
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    {actionType === 'change_status' && (
                                        <div>
                                            <label className="label">Перевести лид в статус:</label>
                                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
                                                {LEAD_STATUSES.map(s => (
                                                    <button key={s.id} onClick={() => setAct({ ...act, status: s.id })}
                                                        className={`flex items-center gap-2 p-3 rounded-xl border transition-all ${act.status === s.id ? 'border-amber-500/40 bg-amber-500/5' : 'border-[#2a2e3a] bg-[#22262f] hover:border-[#3a3e4a]'}`}>
                                                        <span className="w-3 h-3 rounded-full" style={{ backgroundColor: s.color }} />
                                                        <span className={`text-sm ${act.status === s.id ? 'text-amber-300 font-medium' : 'text-white'}`}>{s.label}</span>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {actionType === 'notify_manager' && (
                                        <div className="bg-blue-500/5 border border-blue-500/15 rounded-xl px-5 py-6 text-center">
                                            <span className="text-4xl">🔔</span>
                                            <p className="text-white font-medium mt-3">Push-уведомление менеджеру</p>
                                            <p className="text-xs text-[#8b8fa3] mt-1">Придёт уведомление в браузер с именем клиента</p>
                                        </div>
                                    )}

                                    {actionType === 'start_sequence' && (
                                        <div>
                                            <label className="label">Выберите цепочку:</label>
                                            {sequences.length > 0 ? (
                                                <div className="grid grid-cols-1 gap-2 mt-2">
                                                    {sequences.map(seq => (
                                                        <button key={seq.id} onClick={() => setAct({ ...act, sequenceId: seq.id })}
                                                            className={`flex items-center gap-3 p-3 rounded-xl border transition-all text-left ${act.sequenceId === seq.id ? 'border-amber-500/40 bg-amber-500/5' : 'border-[#2a2e3a] bg-[#22262f] hover:border-[#3a3e4a]'}`}>
                                                            <ListOrdered size={18} className={act.sequenceId === seq.id ? 'text-amber-400' : 'text-[#8b8fa3]'} />
                                                            <div>
                                                                <p className={`text-sm ${act.sequenceId === seq.id ? 'text-amber-300 font-medium' : 'text-white'}`}>{seq.name}</p>
                                                                {seq.description && <p className="text-[10px] text-[#8b8fa3]">{seq.description}</p>}
                                                            </div>
                                                        </button>
                                                    ))}
                                                </div>
                                            ) : (
                                                <p className="text-sm text-[#8b8fa3] mt-2 bg-[#22262f] p-4 rounded-xl border border-[#2a2e3a]">
                                                    Нет цепочек. Сначала создайте цепочку на вкладке «Цепочки».
                                                </p>
                                            )}
                                        </div>
                                    )}

                                    {actionType === 'send_offer' && (
                                        <div className="bg-pink-500/5 border border-pink-500/15 rounded-xl px-5 py-6 text-center">
                                            <span className="text-4xl">🎁</span>
                                            <p className="text-white font-medium mt-3">AI сгенерирует персональное КП</p>
                                            <p className="text-xs text-[#8b8fa3] mt-1">На основе профиля клиента бот создаст и отправит коммерческое предложение</p>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* STEP 3: Name + Settings */}
                            {wizardStep === 3 && (
                                <div className="space-y-5">
                                    <h3 className="text-white font-semibold mb-1">Финальные настройки</h3>

                                    {/* Preview */}
                                    <div className="bg-[#22262f] rounded-xl p-4 border border-[#2a2e3a]">
                                        <p className="text-[10px] text-[#6b6f80] uppercase tracking-wider mb-2">Превью триггера</p>
                                        <div className="flex items-center gap-2 text-sm">
                                            <span>{TRIGGER_TYPES.find(t => t.id === triggerType)?.icon}</span>
                                            <span className="text-white font-medium">{TRIGGER_TYPES.find(t => t.id === triggerType)?.label}</span>
                                            <ArrowRight size={14} className="text-[#6b6f80]" />
                                            <span>{ACTION_TYPES.find(a => a.id === actionType)?.icon}</span>
                                            <span className="text-amber-300 font-medium">{ACTION_TYPES.find(a => a.id === actionType)?.label}</span>
                                        </div>
                                    </div>

                                    <div>
                                        <label className="label">Название триггера (необязательно)</label>
                                        <input className="input" value={triggerName} onChange={e => setTriggerName(e.target.value)}
                                            placeholder={autoName()} />
                                        <p className="text-[10px] text-[#6b6f80] mt-1">Если оставить пустым — имя сгенерируется автоматически</p>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <div>
                                            <label className="label">Не чаще чем раз в...</label>
                                            <select className="input" value={cooldownMinutes} onChange={e => setCooldownMinutes(Number(e.target.value))}>
                                                <option value={0}>Без ограничений</option>
                                                <option value={5}>5 минут</option>
                                                <option value={15}>15 минут</option>
                                                <option value={30}>30 минут</option>
                                                <option value={60}>1 час</option>
                                                <option value={180}>3 часа</option>
                                                <option value={360}>6 часов</option>
                                                <option value={720}>12 часов</option>
                                                <option value={1440}>1 день</option>
                                                <option value={10080}>1 неделя</option>
                                            </select>
                                        </div>
                                        <div>
                                            <label className="label">Максимум срабатываний на клиента</label>
                                            <select className="input" value={maxExecutions} onChange={e => setMaxExecutions(Number(e.target.value))}>
                                                <option value={0}>Без лимита</option>
                                                <option value={1}>1 раз</option>
                                                <option value={2}>2 раза</option>
                                                <option value={3}>3 раза</option>
                                                <option value={5}>5 раз</option>
                                                <option value={10}>10 раз</option>
                                            </select>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Footer buttons */}
                        <div className="flex items-center justify-between px-6 py-4 border-t border-[#2a2e3a]">
                            <button onClick={() => { if (wizardStep > 0) setWizardStep(wizardStep - 1); else setWizardOpen(false); }}
                                className="px-4 py-2 text-sm text-[#8b8fa3] hover:text-white transition-colors">
                                {wizardStep === 0 ? 'Отмена' : '← Назад'}
                            </button>
                            {wizardStep < 3 ? (
                                <button onClick={() => setWizardStep(wizardStep + 1)}
                                    disabled={wizardStep === 1 && triggerType === 'keyword' && cond.keywords.length === 0}
                                    className="px-5 py-2 bg-amber-500 text-black rounded-lg text-sm font-semibold hover:bg-amber-400 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                                    Далее →
                                </button>
                            ) : (
                                <button onClick={handleCreateTrigger} disabled={creating || (actionType === 'send_message' && !act.message.trim())}
                                    className="px-5 py-2 bg-amber-500 text-black rounded-lg text-sm font-semibold hover:bg-amber-400 transition-colors disabled:opacity-40 flex items-center gap-2">
                                    {creating ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                                    Создать триггер
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* ===== SEQUENCES TAB ===== */}
            {!loading && tab === 'sequences' && (
                <div>
                    <div className="flex justify-between items-center mb-4">
                        <span className="text-sm text-[#8b8fa3]">{sequences.length} цепочек</span>
                        <button onClick={() => setShowSeqForm(!showSeqForm)} className="flex items-center gap-2 px-4 py-2 bg-blue-500/10 text-blue-400 rounded-lg hover:bg-blue-500/20 border border-blue-500/20 text-sm font-medium">
                            <Plus size={16} /> Новая цепочка
                        </button>
                    </div>

                    {showSeqForm && (
                        <div className="card mb-6">
                            <div className="card-body space-y-3">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div>
                                        <label className="label">Название</label>
                                        <input className="input" value={seqForm.name} onChange={e => setSeqForm({ ...seqForm, name: e.target.value })} placeholder="Онбординг новых клиентов" />
                                    </div>
                                    <div>
                                        <label className="label">Описание</label>
                                        <input className="input" value={seqForm.description} onChange={e => setSeqForm({ ...seqForm, description: e.target.value })} placeholder="Серия приветственных сообщений" />
                                    </div>
                                </div>
                                <button onClick={handleCreateSequence} disabled={!seqForm.name} className="flex items-center gap-2 px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-400 text-sm font-medium disabled:opacity-40">
                                    <Plus size={16} /> Создать
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="space-y-3">
                        {sequences.map(seq => {
                            const isExpanded = expandedSeq === seq.id;
                            const steps = seqSteps[seq.id] || [];
                            return (
                                <div key={seq.id} className="card">
                                    <div className="card-body">
                                        <div className="flex items-center gap-3 cursor-pointer" onClick={() => {
                                            if (isExpanded) { setExpandedSeq(null); } else { setExpandedSeq(seq.id); loadSteps(seq.id); }
                                        }}>
                                            <ListOrdered size={20} className="text-blue-400 flex-shrink-0" />
                                            <div className="flex-1 min-w-0">
                                                <h3 className="text-white font-medium text-sm">{seq.name}</h3>
                                                {seq.description && <p className="text-xs text-[#8b8fa3]">{seq.description}</p>}
                                            </div>
                                            <span className="text-xs text-[#8b8fa3] flex-shrink-0">{steps.length} шагов</span>
                                            {isExpanded ? <ChevronUp size={16} className="text-[#8b8fa3]" /> : <ChevronDown size={16} className="text-[#8b8fa3]" />}
                                            <button onClick={(e) => { e.stopPropagation(); handleDeleteSequence(seq.id); }} className="p-1.5 hover:bg-red-500/10 rounded-lg text-[#8b8fa3] hover:text-red-400">
                                                <Trash2 size={14} />
                                            </button>
                                        </div>

                                        {isExpanded && (
                                            <div className="mt-4 border-t border-[#2a2e3a] pt-4 space-y-3">
                                                {/* Timeline view */}
                                                {steps.map((step, idx) => (
                                                    <div key={step.id} className="flex items-start gap-3">
                                                        {/* Timeline dot + line */}
                                                        <div className="flex flex-col items-center flex-shrink-0">
                                                            <div className="w-8 h-8 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center text-xs font-bold border-2 border-blue-500/30">
                                                                {idx + 1}
                                                            </div>
                                                            {idx < steps.length - 1 && <div className="w-0.5 h-8 bg-[#2a2e3a] mt-1" />}
                                                        </div>
                                                        {/* Content */}
                                                        <div className="flex-1 bg-[#1e2128] rounded-xl p-3 border border-[#2a2e3a] group">
                                                            <p className="text-sm text-white">{step.messageTemplate}</p>
                                                            <div className="flex items-center gap-3 mt-2 text-[10px] text-[#8b8fa3]">
                                                                <span className="flex items-center gap-1 bg-[#22262f] px-2 py-0.5 rounded-md">
                                                                    <Clock size={10} />
                                                                    {step.delayMinutes >= 60 ? `${Math.round(step.delayMinutes / 60)}ч` : `${step.delayMinutes}мин`} задержка
                                                                </span>
                                                                {step.useAiPersonalization ? <span className="bg-purple-500/10 text-purple-400 px-2 py-0.5 rounded-md">🤖 AI персонализация</span> : null}
                                                                <button onClick={() => handleDeleteStep(seq.id, step.id)} className="ml-auto opacity-0 group-hover:opacity-100 text-[#6b6f80] hover:text-red-400 transition-all">
                                                                    <Trash2 size={12} />
                                                                </button>
                                                            </div>
                                                        </div>
                                                    </div>
                                                ))}

                                                {/* Add step */}
                                                <div className="bg-[#1e2128] rounded-xl p-4 border border-dashed border-[#2a2e3a]">
                                                    <p className="text-xs text-[#8b8fa3] mb-3">Добавить шаг:</p>
                                                    <div className="space-y-3">
                                                        <textarea className="input h-20 text-sm" value={newStep.messageTemplate} onChange={e => setNewStep({ ...newStep, messageTemplate: e.target.value })}
                                                            placeholder="Привет, {clientName}! Как дела? Остались вопросы?" />
                                                        <div className="flex items-center gap-3">
                                                            <div className="flex-1">
                                                                <label className="text-[10px] text-[#6b6f80]">Задержка перед отправкой</label>
                                                                <select className="input text-sm mt-0.5" value={newStep.delayMinutes} onChange={e => setNewStep({ ...newStep, delayMinutes: Number(e.target.value) })}>
                                                                    <option value={5}>5 минут</option>
                                                                    <option value={15}>15 минут</option>
                                                                    <option value={30}>30 минут</option>
                                                                    <option value={60}>1 час</option>
                                                                    <option value={180}>3 часа</option>
                                                                    <option value={360}>6 часов</option>
                                                                    <option value={720}>12 часов</option>
                                                                    <option value={1440}>1 день</option>
                                                                    <option value={2880}>2 дня</option>
                                                                    <option value={4320}>3 дня</option>
                                                                    <option value={10080}>1 неделя</option>
                                                                </select>
                                                            </div>
                                                            <label className="flex items-center gap-2 cursor-pointer mt-4">
                                                                <input type="checkbox" checked={newStep.useAiPersonalization}
                                                                    onChange={e => setNewStep({ ...newStep, useAiPersonalization: e.target.checked })}
                                                                    className="w-4 h-4 rounded bg-[#22262f] border-[#2a2e3a] accent-purple-500" />
                                                                <span className="text-xs text-[#8b8fa3]">🤖 AI персонализация</span>
                                                            </label>
                                                            <button onClick={() => handleAddStep(seq.id)} disabled={!newStep.messageTemplate.trim()}
                                                                className="mt-4 px-4 py-2 bg-blue-500/10 text-blue-400 rounded-lg hover:bg-blue-500/20 border border-blue-500/20 text-sm disabled:opacity-30">
                                                                <Plus size={16} />
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                        {sequences.length === 0 && !showSeqForm && (
                            <div className="text-center py-16 border-2 border-dashed border-[#2a2e3a] rounded-xl">
                                <ListOrdered size={40} className="mx-auto text-[#3a3e4a] mb-3" />
                                <h3 className="text-white font-semibold mb-1">Нет цепочек</h3>
                                <p className="text-sm text-[#8b8fa3] mb-4">Создайте серию автоматических сообщений для клиентов</p>
                                <button onClick={() => setShowSeqForm(true)} className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-500/10 text-blue-400 rounded-xl hover:bg-blue-500/20 border border-blue-500/20 text-sm font-medium">
                                    <Plus size={16} /> Создать цепочку
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* ===== LOG TAB ===== */}
            {!loading && tab === 'log' && (
                <div>
                    <p className="text-sm text-[#8b8fa3] mb-4">{log.length > 0 ? `Последние ${log.length} срабатываний` : 'Лог выполнений триггеров'}</p>
                    <div className="space-y-2">
                        {log.map((entry: any) => {
                            const tt = TRIGGER_TYPES.find(t => t.id === entry.triggerType);
                            const at = ACTION_TYPES.find(a => a.id === entry.actionType);
                            return (
                                <div key={entry.id} className="flex items-center gap-3 bg-[#22262f] rounded-lg px-4 py-3 border border-[#2a2e3a]">
                                    <span className="text-lg">{tt?.icon || '⚡'}</span>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2">
                                            <span className="text-sm text-white font-medium">{entry.triggerName || `Триггер #${entry.triggerId}`}</span>
                                            <ArrowRight size={12} className="text-[#6b6f80]" />
                                            <span className="text-xs text-amber-300">{at?.icon} {at?.label || entry.actionType}</span>
                                        </div>
                                        <p className="text-[10px] text-[#6b6f80] mt-0.5">
                                            Клиент: {entry.chatId?.replace('@c.us', '').replace('tg_', 'TG: ').replace('email_', '📧 ')}
                                        </p>
                                    </div>
                                    <span className="text-[10px] text-[#6b6f80] flex-shrink-0">{new Date(entry.createdAt).toLocaleString('ru-RU')}</span>
                                </div>
                            );
                        })}
                        {log.length === 0 && (
                            <div className="text-center py-16 border-2 border-dashed border-[#2a2e3a] rounded-xl">
                                <Zap size={40} className="mx-auto text-[#3a3e4a] mb-3" />
                                <h3 className="text-white font-semibold mb-1">История пуста</h3>
                                <p className="text-sm text-[#8b8fa3]">Когда триггеры начнут срабатывать — записи появятся здесь</p>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
