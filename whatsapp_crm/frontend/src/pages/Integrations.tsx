import { useEffect, useState, useCallback, useRef } from 'react';
import { useInstance } from '../context/InstanceContext';
import { updateInstance, getGreenApiStatus, getGreenApiQR, setupGreenApiWebhook, greenApiLogout, greenApiReboot, getTemplates, createTemplate, deleteTemplate, testPushNotification, getAiModels } from '../api';
import { Save, Brain, Calendar, Wifi, Thermometer, CheckCircle, Database, RefreshCw, LogOut, Power, QrCode, Link, AlertCircle, Phone, Globe, Loader2, Bell, MessageSquare, Plus, Trash2, Send, Target } from 'lucide-react';

// ===================== Types =====================

type ConnectionState = 'notConfigured' | 'loading' | 'authorized' | 'notAuthorized' | 'blocked' | 'starting' | 'yellowCard' | 'sleepMode' | 'error';

interface WaSettings {
    wid?: string;
    phone?: string;
    pushName?: string;
    avatar?: string;
}

// ===================== Main Component =====================

export default function Integrations() {
    const { instances, currentInstanceId, refreshInstances } = useInstance();
    const [formData, setFormData] = useState<any>({});
    const [loading, setLoading] = useState(false);
    const [saved, setSaved] = useState(false);

    // GREEN-API connection state
    const [connectionState, setConnectionState] = useState<ConnectionState>('notConfigured');
    const [waSettings, setWaSettings] = useState<WaSettings | null>(null);
    const [qrCode, setQrCode] = useState<string | null>(null);
    const [qrLoading, setQrLoading] = useState(false);
    const [statusLoading, setStatusLoading] = useState(false);
    const [webhookLoading, setWebhookLoading] = useState(false);
    const [webhookResult, setWebhookResult] = useState<{ success: boolean; url?: string } | null>(null);
    const [actionLoading, setActionLoading] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const qrIntervalRef = useRef<any>(null);

    // Templates state
    const [templates, setTemplates] = useState<any[]>([]);
    const [newTemplateLabel, setNewTemplateLabel] = useState('');
    const [newTemplateText, setNewTemplateText] = useState('');
    const [templateLoading, setTemplateLoading] = useState(false);
    const [pushTestLoading, setPushTestLoading] = useState(false);
    const [pushTestResult, setPushTestResult] = useState<string | null>(null);
    const [aiModels, setAiModels] = useState<{ id: string; name?: string }[]>([]);
    const [aiModelsLoading, setAiModelsLoading] = useState(false);
    const [aiModelsError, setAiModelsError] = useState<string | null>(null);

    useEffect(() => {
        const inst = instances.find(i => i.id === currentInstanceId);
        if (inst) {
            setFormData({
                ...inst,
                aiProvider: 'yandex',
                yandexGptModelUri: inst.yandexGptModelUri || 'gpt-oss-120b',
                aiResponseFormat: inst.aiResponseFormat || 'json_object',
            });
        }
        // Load templates for this instance
        if (currentInstanceId) {
            getTemplates(currentInstanceId).then(d => {
                if (d.success) setTemplates(d.templates || []);
            }).catch(() => { });
        }
    }, [currentInstanceId, instances]);

    // Fetch GREEN-API status when instance changes
    // force=true bypasses server cache (used only for manual refresh button)
    const checkStatus = useCallback(async (force = false) => {
        if (!currentInstanceId) return;
        const inst = instances.find(i => i.id === currentInstanceId);
        if (!inst?.greenApiInstance || !inst?.greenApiToken) {
            setConnectionState('notConfigured');
            setWaSettings(null);
            setQrCode(null);
            return;
        }

        setStatusLoading(true);
        setActionError(null);
        try {
            const data = await getGreenApiStatus(currentInstanceId, force);
            if (data.success && data.state) {
                const state = data.state.stateInstance as ConnectionState;
                setConnectionState(state);
                setWaSettings(data.waSettings || null);
            } else {
                // Don't show error state if we had a previous good state
                if (!data.error?.includes('429')) {
                    setConnectionState('error');
                }
                setActionError(data.error || 'Failed to get status');
            }
        } catch (e: any) {
            const errMsg = e.response?.data?.error || e.message || '';
            const is429 = e.response?.status === 429 || errMsg.includes('429');
            // On rate limit, keep last known state, show soft warning
            if (is429) {
                // Don't change connectionState — keep whatever we had
                setActionError('Слишком частые запросы к GREEN-API. Подождите немного.');
            } else {
                setConnectionState('error');
                setActionError(errMsg);
            }
        }
        setStatusLoading(false);
    }, [currentInstanceId, instances]);

    useEffect(() => {
        // On page mount: use cached status (force=false) — no rate limit risk
        checkStatus(false);
        return () => {
            if (qrIntervalRef.current) clearInterval(qrIntervalRef.current);
        };
    }, [checkStatus]);

    // Auto-fetch QR when not authorized
    const fetchQR = useCallback(async () => {
        if (!currentInstanceId) return;
        setQrLoading(true);
        try {
            const data = await getGreenApiQR(currentInstanceId);
            if (data.success) {
                if (data.type === 'qrCode') {
                    setQrCode(data.message);
                } else if (data.type === 'alreadyLogged') {
                    setQrCode(null);
                    checkStatus();
                } else if (data.type === 'error') {
                    setQrCode(null);
                    setActionError(data.message);
                }
            } else {
                setActionError(data.error || 'QR error');
            }
        } catch (e: any) {
            setActionError(e.response?.data?.error || e.message);
        }
        setQrLoading(false);
    }, [currentInstanceId, checkStatus]);

    // Start QR polling when notAuthorized
    useEffect(() => {
        if (qrIntervalRef.current) {
            clearInterval(qrIntervalRef.current);
            qrIntervalRef.current = null;
        }
        if (connectionState === 'notAuthorized') {
            fetchQR();
            qrIntervalRef.current = setInterval(() => {
                fetchQR();
            }, 5000);
        } else {
            setQrCode(null);
        }
        return () => {
            if (qrIntervalRef.current) clearInterval(qrIntervalRef.current);
        };
    }, [connectionState, fetchQR]);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        setFormData({ ...formData, [e.target.name]: e.target.value });
        setSaved(false);
    };

    const loadAiModels = useCallback(async () => {
        if (!currentInstanceId) return;
        setAiModelsLoading(true);
        setAiModelsError(null);
        try {
            const data = await getAiModels(currentInstanceId);
            if (data.success) {
                setAiModels(data.models || []);
            } else {
                setAiModelsError(data.error || 'Не удалось получить список моделей');
            }
        } catch (e: any) {
            setAiModelsError(e.response?.data?.error || e.message || 'Не удалось получить список моделей');
        }
        setAiModelsLoading(false);
    }, [currentInstanceId]);

    useEffect(() => {
        if (currentInstanceId) {
            loadAiModels();
        }
    }, [currentInstanceId, loadAiModels]);

    const handleSave = async () => {
        if (!currentInstanceId) return;
        setLoading(true);
        try {
            await updateInstance(currentInstanceId, {
                ...formData,
                aiProvider: 'yandex',
                yandexGptModelUri: String(formData.yandexGptModelUri || '').trim() || 'gpt-oss-120b',
            });
            await refreshInstances();
            setSaved(true);
            setTimeout(() => setSaved(false), 3000);
            // Re-check status after saving credentials
            setTimeout(() => checkStatus(), 500);
        } catch (e) {
            alert('Ошибка сохранения');
        }
        setLoading(false);
    };

    const handleSetupWebhook = async () => {
        if (!currentInstanceId) return;
        setWebhookLoading(true);
        setWebhookResult(null);
        setActionError(null);
        try {
            const data = await setupGreenApiWebhook(currentInstanceId);
            setWebhookResult({ success: data.success, url: data.webhookUrl });
            if (!data.success) setActionError(data.error);
        } catch (e: any) {
            setWebhookResult({ success: false });
            setActionError(e.response?.data?.error || e.message);
        }
        setWebhookLoading(false);
    };

    const handleLogout = async () => {
        if (!currentInstanceId || !confirm('Отключить аккаунт WhatsApp от этого инстанса?')) return;
        setActionLoading('logout');
        setActionError(null);
        try {
            await greenApiLogout(currentInstanceId);
            await checkStatus();
        } catch (e: any) {
            setActionError(e.response?.data?.error || e.message);
        }
        setActionLoading(null);
    };

    const handleReboot = async () => {
        if (!currentInstanceId) return;
        setActionLoading('reboot');
        setActionError(null);
        try {
            await greenApiReboot(currentInstanceId);
            setTimeout(() => checkStatus(), 3000);
        } catch (e: any) {
            setActionError(e.response?.data?.error || e.message);
        }
        setActionLoading(null);
    };

    if (!currentInstanceId) {
        return (
            <div className="flex items-center justify-center h-full">
                <p className="text-[#8b8fa3]">Выберите бизнес в боковом меню</p>
            </div>
        );
    }

    return (
        <div className="max-w-4xl mx-auto pb-10">
            <div className="flex justify-between items-center mb-8">
                <div>
                    <h1 className="text-2xl font-bold text-white">Настройки</h1>
                    <p className="text-[#8b8fa3] text-sm mt-1">Интеграции и конфигурация AI для текущего бизнеса</p>
                </div>
                <button onClick={handleSave} disabled={loading} className="btn-primary">
                    {loading ? (
                        <span className="flex items-center gap-2">
                            <Loader2 size={16} className="animate-spin" />
                            Сохранение...
                        </span>
                    ) : saved ? (
                        <span className="flex items-center gap-2"><CheckCircle size={18} /> Сохранено!</span>
                    ) : (
                        <span className="flex items-center gap-2"><Save size={18} /> Сохранить</span>
                    )}
                </button>
            </div>

            <div className="space-y-6">
                {/* ========== GREEN API CONNECTION ========== */}
                <Section title="WhatsApp (Green API)" subtitle="Подключение и управление WhatsApp аккаунтом" icon={<Wifi size={20} className="text-[#00c2ff]" />}>
                    {/* Credentials */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                        <div>
                            <label className="label">ID Instance</label>
                            <input
                                name="greenApiInstance"
                                value={formData.greenApiInstance || ''}
                                onChange={handleChange}
                                className="input"
                                placeholder="1103433560"
                            />
                        </div>
                        <div>
                            <label className="label">API Token</label>
                            <input
                                name="greenApiToken"
                                value={formData.greenApiToken || ''}
                                onChange={handleChange}
                                className="input"
                                type="password"
                                placeholder="a96c709411904028..."
                            />
                        </div>
                    </div>
                    <div className="mb-6">
                        <label className="label flex items-center gap-1.5">
                            <Globe size={12} className="text-[#8b8fa3]" />
                            API URL (опционально)
                        </label>
                        <input
                            name="greenApiUrl"
                            value={formData.greenApiUrl || 'https://api.green-api.com'}
                            onChange={handleChange}
                            className="input"
                            placeholder="https://api.green-api.com"
                        />
                        <p className="text-xs text-[#8b8fa3] mt-1">Оставьте по умолчанию, если не знаете нужный URL. Некоторые инстансы используют 1103.api.green-api.com</p>
                    </div>

                    {/* Connection Status */}
                    <div className="bg-[#22262f] rounded-xl p-5 border border-[#2a2e3a]">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="text-white font-medium flex items-center gap-2">
                                <Power size={16} /> Статус подключения
                            </h3>
                            <button
                                onClick={() => checkStatus(true)}
                                disabled={statusLoading}
                                className="text-xs text-[#8b8fa3] hover:text-white flex items-center gap-1 transition-colors"
                            >
                                <RefreshCw size={12} className={statusLoading ? 'animate-spin' : ''} />
                                Обновить
                            </button>
                        </div>

                        {/* Status Badge */}
                        <div className="flex items-center gap-3 mb-4">
                            <StatusBadge state={connectionState} />
                            {waSettings?.phone && (
                                <span className="text-sm text-[#8b8fa3] flex items-center gap-1.5">
                                    <Phone size={14} className="text-[#00c2ff]" />
                                    +{waSettings.phone}
                                    {waSettings.pushName && <span className="text-[#e4e6eb]">({waSettings.pushName})</span>}
                                </span>
                            )}
                        </div>

                        {/* Error message */}
                        {actionError && (
                            <div className="flex items-start gap-2 bg-red-500/10 text-red-400 px-4 py-3 rounded-lg mb-4 text-sm">
                                <AlertCircle size={16} className="mt-0.5 flex-shrink-0" />
                                <span>{actionError}</span>
                            </div>
                        )}

                        {/* QR Code Panel */}
                        {connectionState === 'notAuthorized' && (
                            <div className="bg-[#1a1d27] rounded-xl p-6 mb-4 border border-[#2a2e3a] flex flex-col items-center">
                                <div className="flex items-center gap-2 mb-4">
                                    <QrCode size={20} className="text-[#00c2ff]" />
                                    <span className="text-white font-medium">Сканируйте QR-код</span>
                                </div>
                                {qrLoading && !qrCode ? (
                                    <div className="w-[264px] h-[264px] flex items-center justify-center">
                                        <Loader2 size={32} className="animate-spin text-[#00c2ff]" />
                                    </div>
                                ) : qrCode ? (
                                    <div className="bg-white p-3 rounded-xl">
                                        <img
                                            src={`data:image/png;base64,${qrCode}`}
                                            alt="QR Code"
                                            className="w-[240px] h-[240px]"
                                        />
                                    </div>
                                ) : (
                                    <div className="w-[264px] h-[264px] flex items-center justify-center text-[#8b8fa3] text-sm">
                                        QR-код недоступен
                                    </div>
                                )}
                                <p className="text-xs text-[#8b8fa3] mt-4 text-center max-w-sm">
                                    Откройте <strong>WhatsApp Business</strong> на телефоне → Настройки → Привязанные устройства → Привязать устройство
                                </p>
                                <p className="text-xs text-[#8b8fa3]/60 mt-1">
                                    QR обновляется автоматически каждые 5 секунд
                                </p>
                            </div>
                        )}

                        {/* Action Buttons */}
                        {connectionState !== 'notConfigured' && (
                            <div className="flex flex-wrap gap-3">
                                {/* Setup Webhook */}
                                <button
                                    onClick={handleSetupWebhook}
                                    disabled={webhookLoading || connectionState === 'error'}
                                    className="flex items-center gap-2 text-sm px-4 py-2.5 bg-[#00c2ff]/10 text-[#00c2ff] rounded-lg hover:bg-[#00c2ff]/20 transition-all disabled:opacity-50 border border-[#00c2ff]/20"
                                >
                                    {webhookLoading ? <Loader2 size={14} className="animate-spin" /> : <Link size={14} />}
                                    Настроить Webhook
                                </button>

                                {/* Reboot */}
                                <button
                                    onClick={handleReboot}
                                    disabled={actionLoading === 'reboot'}
                                    className="flex items-center gap-2 text-sm px-4 py-2.5 bg-[#f59e0b]/10 text-[#f59e0b] rounded-lg hover:bg-[#f59e0b]/20 transition-all disabled:opacity-50 border border-[#f59e0b]/20"
                                >
                                    {actionLoading === 'reboot' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                                    Перезагрузить
                                </button>

                                {/* Logout */}
                                {connectionState === 'authorized' && (
                                    <button
                                        onClick={handleLogout}
                                        disabled={actionLoading === 'logout'}
                                        className="flex items-center gap-2 text-sm px-4 py-2.5 bg-red-500/10 text-red-400 rounded-lg hover:bg-red-500/20 transition-all disabled:opacity-50 border border-red-500/20"
                                    >
                                        {actionLoading === 'logout' ? <Loader2 size={14} className="animate-spin" /> : <LogOut size={14} />}
                                        Отключить
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Webhook result */}
                        {webhookResult && (
                            <div className={`mt-3 text-sm px-4 py-3 rounded-lg flex items-start gap-2 ${webhookResult.success
                                ? 'bg-[#00c2ff]/10 text-[#00c2ff]'
                                : 'bg-red-500/10 text-red-400'
                                }`}>
                                {webhookResult.success ? <CheckCircle size={16} className="mt-0.5 flex-shrink-0" /> : <AlertCircle size={16} className="mt-0.5 flex-shrink-0" />}
                                <div>
                                    {webhookResult.success
                                        ? <>Webhook настроен: <code className="text-xs bg-black/20 px-1.5 py-0.5 rounded">{webhookResult.url}</code></>
                                        : 'Ошибка настройки webhook'
                                    }
                                </div>
                            </div>
                        )}
                    </div>
                </Section>

                {/* ========== AI BRAIN ========== */}
                <Section title="AI Мозг" subtitle="Провайдер, модель и промпт" icon={<Brain size={20} className="text-purple-400" />}>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                        <div>
                            <label className="label">AI Провайдер</label>
                            <input value="AITunnel" className="input" disabled readOnly />
                        </div>
                        <div>
                            <label className="label">Формат ответа</label>
                            <select name="aiResponseFormat" value={formData.aiResponseFormat || 'json_object'} onChange={handleChange} className="input">
                                <option value="json_object">JSON (Универсальный Агент)</option>
                                <option value="text">Обычный текст</option>
                            </select>
                            <p className="text-xs text-[#8b8fa3] mt-1">JSON — AI автоматически меняет статусы лидов и управляет воронкой</p>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">AITunnel Модель</label>
                            <div className="flex gap-2">
                                <input
                                    name="yandexGptModelUri"
                                    value={formData.yandexGptModelUri || 'gpt-oss-120b'}
                                    onChange={handleChange}
                                    className="input flex-1"
                                    list="aitunnel-model-options"
                                    placeholder="gpt-oss-120b"
                                />
                                <button type="button" onClick={loadAiModels} disabled={aiModelsLoading} className="btn-secondary px-3" title="Обновить список моделей">
                                    <RefreshCw size={16} className={aiModelsLoading ? 'animate-spin' : ''} />
                                </button>
                            </div>
                            <datalist id="aitunnel-model-options">
                                {aiModels.map(model => (
                                    <option key={model.id} value={model.id}>{model.name || model.id}</option>
                                ))}
                            </datalist>
                            {aiModelsError && (
                                <p className="text-xs text-amber-400/80 mt-1">{aiModelsError}</p>
                            )}
                        </div>
                        <div>
                            <label className="label">AITunnel API Ключ</label>
                            <input name="yandexGptKey" value={formData.yandexGptKey || ''} onChange={handleChange} className="input" type="password" placeholder="sk-..." />
                        </div>
                    </div>

                    <div className="mt-4">
                        <div className="flex items-center gap-2 mb-1.5">
                            <Thermometer size={14} className="text-orange-400" />
                            <label className="label mb-0">Температура: <span className="text-[#00c2ff] font-bold">{formData.aiTemperature || '0.3'}</span></label>
                        </div>
                        <input
                            name="aiTemperature"
                            type="range"
                            min="0" max="1" step="0.1"
                            value={formData.aiTemperature || 0.3}
                            onChange={handleChange}
                            className="w-full h-2 bg-[#22262f] rounded-lg appearance-none cursor-pointer accent-[#00c2ff]"
                        />
                        <div className="flex justify-between text-[10px] text-[#8b8fa3] mt-1">
                            <span>Строгий (0.0)</span>
                            <span>Креативный (1.0)</span>
                        </div>
                    </div>

                    <div className="mt-4">
                        <div className="flex items-center gap-2 mb-1.5">
                            <Target size={14} className="text-emerald-400" />
                            <label className="label mb-0">Цель продажи</label>
                        </div>
                        <select name="salesGoal" value={formData.salesGoal || 'call'} onChange={handleChange} className="input">
                            <option value="call">📞 Созвон / Зум-колл</option>
                            <option value="payment">💳 Оплата</option>
                            <option value="human_handoff">👤 Передать живому менеджеру</option>
                            <option value="booking">📅 Запись (YClients)</option>
                        </select>
                        <p className="text-xs text-[#8b8fa3] mt-1">К чему AI должен вести клиента на финальном этапе воронки</p>
                    </div>

                    <div className="mt-6">
                        <label className="label">Системный Промпт</label>
                        <p className="text-xs text-[#8b8fa3] mb-2">Опишите роль бота, прайс-лист, скрипты продаж</p>
                        <textarea
                            name="systemPrompt"
                            value={formData.systemPrompt || ''}
                            onChange={handleChange}
                            rows={8}
                            className="input h-auto font-mono text-sm leading-relaxed"
                            placeholder={"Ты — администратор салона красоты «Beauty».\nНаши услуги:\n- Стрижка: 1500₽\n- Окрашивание: 4000₽\n\nПравила:\n- Будь вежливым и профессиональным\n- Предлагай запись, если клиент заинтересован"}
                        />
                    </div>
                </Section>

                {/* ========== YCLIENTS ========== */}
                <Section title="YClients" subtitle="Онлайн-запись" icon={<Calendar size={20} className="text-orange-400" />}>
                    <div>
                        <label className="label">Ссылка на запись</label>
                        <input name="yclientsLink" value={formData.yclientsLink || ''} onChange={handleChange} className="input" placeholder="https://n1234.yclients.com/..." />
                        <p className="text-xs text-[#8b8fa3] mt-1">Бот отправит эту ссылку, когда клиент подтвердит запись</p>
                    </div>
                </Section>

                {/* ========== QUICK REPLY TEMPLATES ========== */}
                <Section title="Быстрые ответы" subtitle="Шаблоны сообщений для отправки в 1 клик из Kanban" icon={<MessageSquare size={20} className="text-[#00c2ff]" />}>
                    <p className="text-xs text-[#8b8fa3] mb-4">
                        Создайте шаблоны — они появятся на каждой карточке в разделе <strong className="text-white">Лиды</strong>.
                        При нажатии сообщение отправляется клиенту через WhatsApp мгновенно.
                    </p>

                    {/* Existing templates list */}
                    {templates.length > 0 && (
                        <div className="mb-4 space-y-2">
                            {templates.map((t: any) => (
                                <div key={t.id} className="flex items-start gap-3 bg-[#22262f] rounded-xl px-4 py-3 border border-[#2a2e3a]">
                                    <div className="flex-1 min-w-0">
                                        <p className="text-sm font-medium text-white truncate">{t.label}</p>
                                        <p className="text-xs text-[#8b8fa3] mt-0.5 line-clamp-2">{t.text}</p>
                                    </div>
                                    <button
                                        onClick={async () => {
                                            if (!currentInstanceId || !confirm(`Удалить шаблон "${t.label}"?`)) return;
                                            await deleteTemplate(currentInstanceId, t.id);
                                            setTemplates(prev => prev.filter(x => x.id !== t.id));
                                        }}
                                        className="text-[#6b6f80] hover:text-red-400 transition-colors flex-shrink-0"
                                        title="Удалить"
                                    >
                                        <Trash2 size={15} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    {templates.length === 0 && (
                        <div className="text-center py-6 border-2 border-dashed border-[#2a2e3a] rounded-xl text-[#6b6f80] text-sm mb-4">
                            Нет шаблонов. Создайте первый ниже 👇
                        </div>
                    )}

                    {/* Add new template */}
                    <div className="bg-[#22262f] rounded-xl p-4 border border-[#2a2e3a] space-y-3">
                        <p className="text-xs font-medium text-[#8b8fa3]">Добавить шаблон</p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div>
                                <label className="label">Название кнопки</label>
                                <input
                                    value={newTemplateLabel}
                                    onChange={e => setNewTemplateLabel(e.target.value)}
                                    className="input"
                                    placeholder="Добрый день!"
                                />
                            </div>
                            <div>
                                <label className="label">Текст сообщения</label>
                                <input
                                    value={newTemplateText}
                                    onChange={e => setNewTemplateText(e.target.value)}
                                    className="input"
                                    placeholder="Добрый день! Чем могу помочь?"
                                    onKeyDown={async e => {
                                        if (e.key === 'Enter' && newTemplateLabel && newTemplateText && currentInstanceId) {
                                            setTemplateLoading(true);
                                            const res = await createTemplate(currentInstanceId, { label: newTemplateLabel, text: newTemplateText });
                                            if (res.success) { setTemplates(prev => [...prev, res.template]); setNewTemplateLabel(''); setNewTemplateText(''); }
                                            setTemplateLoading(false);
                                        }
                                    }}
                                />
                            </div>
                        </div>
                        <button
                            disabled={!newTemplateLabel || !newTemplateText || templateLoading}
                            onClick={async () => {
                                if (!currentInstanceId || !newTemplateLabel || !newTemplateText) return;
                                setTemplateLoading(true);
                                try {
                                    const res = await createTemplate(currentInstanceId, { label: newTemplateLabel, text: newTemplateText });
                                    if (res.success) { setTemplates(prev => [...prev, res.template]); setNewTemplateLabel(''); setNewTemplateText(''); }
                                } catch { }
                                setTemplateLoading(false);
                            }}
                            className="flex items-center gap-2 text-sm px-4 py-2 bg-[#00c2ff]/10 text-[#00c2ff] rounded-lg hover:bg-[#00c2ff]/20 transition-all disabled:opacity-40 border border-[#00c2ff]/20"
                        >
                            {templateLoading ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                            Добавить шаблон
                        </button>
                    </div>

                    {/* Popular presets */}
                    <div className="mt-4">
                        <p className="text-xs text-[#6b6f80] mb-2">Быстрые пресеты (нажмите чтобы добавить):</p>
                        <div className="flex flex-wrap gap-2">
                            {[
                                { label: '👋 Приветствие', text: 'Добрый день! Чем могу вам помочь?' },
                                { label: '📋 Отправь КП', text: 'Высылаем наше коммерческое предложение. Пожалуйста, ознакомьтесь!' },
                                { label: '✅ Запись подтверждена', text: 'Ваша запись подтверждена! Ждём вас.' },
                                { label: '📞 Перезвоним', text: 'Мы вам перезвоним в ближайшее время. Удобно?' },
                                { label: '🤔 Есть вопросы?', text: 'Добрый день! Остались ли у вас вопросы? С удовольствием помогу!' },
                            ].map(preset => (
                                <button
                                    key={preset.label}
                                    onClick={() => { setNewTemplateLabel(preset.label); setNewTemplateText(preset.text); }}
                                    className="text-[11px] px-2.5 py-1 rounded-full bg-[#22262f] border border-[#2a2e3a] text-[#8b8fa3] hover:text-white hover:border-[#00c2ff]/40 transition-all"
                                >
                                    {preset.label}
                                </button>
                            ))}
                        </div>
                    </div>
                </Section>

                {/* ========== CRM ========== */}
                <Section title="Экспорт в CRM" subtitle="Отправка лидов во внешние системы" icon={<Database size={20} className="text-blue-400" />}>
                    <div className="mb-4">
                        <label className="label">CRM Система</label>
                        <select name="crmIntegration" value={formData.crmIntegration || 'none'} onChange={handleChange} className="input">
                            <option value="none">Отключено</option>
                            <option value="amocrm">AmoCRM</option>
                            <option value="bitrix24">Bitrix24</option>
                        </select>
                    </div>

                    {formData.crmIntegration === 'amocrm' && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4 animate-in fade-in slide-in-from-top-2">
                            <div>
                                <label className="label">Домен AmoCRM</label>
                                <input name="amoCrmDomain" value={formData.amoCrmDomain || ''} onChange={handleChange} className="input" placeholder="test.amocrm.ru" />
                            </div>
                            <div>
                                <label className="label">Долгоживущий Access Token</label>
                                <input name="amoCrmAccessToken" value={formData.amoCrmAccessToken || ''} onChange={handleChange} className="input" type="password" placeholder="eyJhb..." />
                                <p className="text-xs text-[#8b8fa3] mt-1">Токен из интеграции AmoCRM</p>
                            </div>
                        </div>
                    )}

                    {formData.crmIntegration === 'bitrix24' && (
                        <div className="mt-4 animate-in fade-in slide-in-from-top-2">
                            <label className="label">URL Входящего Вебхука (Bitrix24)</label>
                            <input name="bitrix24WebhookUrl" value={formData.bitrix24WebhookUrl || ''} onChange={handleChange} className="input" placeholder="https://b24-xyz.bitrix24.ru/rest/1/abcxyz/" />
                            <p className="text-xs text-[#8b8fa3] mt-1">Убедитесь, что вебхук имеет права на редактирование CRM (crm)</p>
                        </div>
                    )}
                </Section>

                {/* ========== YOOKASSA PAYMENTS ========== */}
                <Section title="ЮKassa (Оплаты)" subtitle="Приём платежей от клиентов через WhatsApp" icon={<Database size={20} className="text-emerald-400" />}>
                    <p className="text-xs text-[#8b8fa3] mb-4">
                        Подключите ЮKassa для автоматической генерации ссылок на оплату. AI-агент «Closer» будет отправлять ссылки клиентам, готовым к покупке.
                        После оплаты статус лида автоматически сменится на «Успешно».
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Shop ID</label>
                            <input
                                name="yookassaShopId"
                                value={formData.yookassaShopId || ''}
                                onChange={handleChange}
                                className="input"
                                placeholder="123456"
                            />
                            <p className="text-xs text-[#8b8fa3] mt-1">ID вашего магазина в ЮKassa</p>
                        </div>
                        <div>
                            <label className="label">Секретный ключ</label>
                            <input
                                name="yookassaSecretKey"
                                value={formData.yookassaSecretKey || ''}
                                onChange={handleChange}
                                className="input"
                                type="password"
                                placeholder="test_..."
                            />
                            <p className="text-xs text-[#8b8fa3] mt-1">Секретный ключ из настроек ЮKassa</p>
                        </div>
                    </div>
                    <div className="mt-4 bg-emerald-500/5 border border-emerald-500/20 rounded-xl px-4 py-3">
                        <p className="text-xs text-emerald-300/80">
                            💡 <strong>Как это работает:</strong> Когда клиент в статусе «Предложение» соглашается на цену, AI автоматически генерирует защищённую ссылку на оплату и отправляет в чат. После успешной оплаты лид переходит в «Успешно».
                        </p>
                    </div>
                    <div className="mt-3 bg-[#22262f] rounded-xl px-4 py-3 border border-[#2a2e3a]">
                        <p className="text-xs text-[#8b8fa3]">
                            📌 <strong>Webhook URL:</strong> Укажите в настройках ЮKassa url: <code className="bg-[#1a1d27] px-1.5 py-0.5 rounded text-[#e4e6eb]">{typeof window !== 'undefined' ? window.location.origin : ''}/api/payments/webhook</code>
                        </p>
                    </div>
                </Section>

                {/* ========== TELEGRAM BOT ========== */}
                <Section title="Telegram Bot" subtitle="Автоматический бот в Telegram" icon={<MessageSquare size={20} className="text-[#0088cc]" />}>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Bot Token</label>
                            <input name="telegramBotToken" value={formData.telegramBotToken || ''} onChange={handleChange} className="input" type="password" placeholder="123456789:ABCDefgh..." />
                            <p className="text-xs text-[#8b8fa3] mt-1">Получите токен у @BotFather в Telegram</p>
                        </div>
                        <div>
                            <label className="label">Username бота</label>
                            <input name="telegramBotUsername" value={formData.telegramBotUsername || ''} onChange={handleChange} className="input" placeholder="my_crm_bot" disabled />
                            <p className="text-xs text-[#8b8fa3] mt-1">Заполнится автоматически при подключении</p>
                        </div>
                    </div>
                </Section>

                {/* ========== EMAIL ========== */}
                <Section title="Email (SMTP / IMAP)" subtitle="Отправка и приём писем" icon={<MessageSquare size={20} className="text-[#EA4335]" />}>
                    <p className="text-xs text-[#8b8fa3] mb-4">Настройте SMTP для отправки и IMAP для получения email. Используйте App Password для Gmail.</p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                        <div>
                            <label className="label">SMTP Host</label>
                            <input name="emailSmtpHost" value={formData.emailSmtpHost || ''} onChange={handleChange} className="input" placeholder="smtp.gmail.com" />
                        </div>
                        <div>
                            <label className="label">SMTP Port</label>
                            <input name="emailSmtpPort" value={formData.emailSmtpPort || '587'} onChange={handleChange} className="input" placeholder="587" />
                        </div>
                        <div>
                            <label className="label">Email (логин)</label>
                            <input name="emailSmtpUser" value={formData.emailSmtpUser || ''} onChange={handleChange} className="input" placeholder="your@gmail.com" />
                        </div>
                        <div>
                            <label className="label">Пароль SMTP</label>
                            <input name="emailSmtpPass" value={formData.emailSmtpPass || ''} onChange={handleChange} className="input" type="password" placeholder="App Password" />
                        </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">IMAP Host</label>
                            <input name="emailImapHost" value={formData.emailImapHost || ''} onChange={handleChange} className="input" placeholder="imap.gmail.com" />
                        </div>
                        <div>
                            <label className="label">IMAP Port</label>
                            <input name="emailImapPort" value={formData.emailImapPort || '993'} onChange={handleChange} className="input" placeholder="993" />
                        </div>
                        <div>
                            <label className="label">IMAP логин</label>
                            <input name="emailImapUser" value={formData.emailImapUser || ''} onChange={handleChange} className="input" placeholder="your@gmail.com" />
                        </div>
                        <div>
                            <label className="label">IMAP пароль</label>
                            <input name="emailImapPass" value={formData.emailImapPass || ''} onChange={handleChange} className="input" type="password" placeholder="App Password" />
                        </div>
                    </div>
                    <div className="mt-4">
                        <label className="label">Имя отправителя</label>
                        <input name="emailFromName" value={formData.emailFromName || ''} onChange={handleChange} className="input" placeholder="Beauty Salon CRM" />
                    </div>
                </Section>

                {/* ========== SMART TRIGGERS TOGGLE ========== */}
                <Section title="Умные триггеры" subtitle="Автоматические действия по событиям" icon={<Bell size={20} className="text-amber-400" />}>
                    <div className="flex items-center justify-between bg-[#22262f] rounded-xl px-4 py-3 border border-[#2a2e3a]">
                        <div>
                            <p className="text-white text-sm font-medium">Включить триггеры</p>
                            <p className="text-xs text-[#8b8fa3] mt-0.5">Позволяет автоматически реагировать на события (тишина, ключевые слова, смена статуса)</p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer">
                            <input
                                type="checkbox"
                                className="sr-only peer"
                                checked={!!formData.smartTriggersEnabled && formData.smartTriggersEnabled !== '0' && formData.smartTriggersEnabled !== 0}
                                onChange={e => {
                                    setFormData({ ...formData, smartTriggersEnabled: e.target.checked ? 1 : 0 });
                                    setSaved(false);
                                }}
                            />
                            <div className="w-11 h-6 bg-[#2a2e3a] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500"></div>
                        </label>
                    </div>
                    <div className="mt-3">
                        <a href="/triggers" className="text-sm text-amber-400 hover:text-amber-300 transition-colors">
                            → Управление триггерами и цепочками
                        </a>
                    </div>
                </Section>

                {/* ========== LANGUAGE & PERSONALIZATION ========== */}
                <Section title="Язык и персонализация" subtitle="Автоперевод и настройки языка" icon={<Brain size={20} className="text-cyan-400" />}>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Язык бизнеса по умолчанию</label>
                            <select name="defaultLanguage" value={formData.defaultLanguage || 'ru'} onChange={handleChange} className="input">
                                <option value="ru">Русский</option>
                                <option value="en">English</option>
                                <option value="de">Deutsch</option>
                                <option value="fr">Français</option>
                                <option value="es">Español</option>
                                <option value="tr">Türkçe</option>
                                <option value="ar">العربية</option>
                                <option value="zh">中文</option>
                            </select>
                        </div>
                        <div className="flex items-center">
                            <div className="flex items-center justify-between w-full bg-[#22262f] rounded-xl px-4 py-3 border border-[#2a2e3a]">
                                <div>
                                    <p className="text-white text-sm font-medium">Автоперевод</p>
                                    <p className="text-xs text-[#8b8fa3] mt-0.5">AI переводит сообщения на язык клиента</p>
                                </div>
                                <label className="relative inline-flex items-center cursor-pointer">
                                    <input
                                        type="checkbox"
                                        className="sr-only peer"
                                        checked={!!formData.autoTranslate && formData.autoTranslate !== '0' && formData.autoTranslate !== 0}
                                        onChange={e => {
                                            setFormData({ ...formData, autoTranslate: e.target.checked ? 1 : 0 });
                                            setSaved(false);
                                        }}
                                    />
                                    <div className="w-11 h-6 bg-[#2a2e3a] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-cyan-500"></div>
                                </label>
                            </div>
                        </div>
                    </div>
                </Section>

                {/* ========== AUTO FOLLOW-UP ========== */}
                <Section title="Авто Фоллоу-ап" subtitle="Автоматическое напоминание о себе, если клиент молчит" icon={<Bell size={20} className="text-amber-400" />}>
                    {/* Enable toggle */}
                    <div className="flex items-center justify-between mb-5 bg-[#22262f] rounded-xl px-4 py-3 border border-[#2a2e3a]">
                        <div>
                            <p className="text-white text-sm font-medium">Авто Следующее</p>
                            <p className="text-xs text-[#8b8fa3] mt-0.5">Бот сам напишет клиенту, если тот молчит указанное время</p>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer">
                            <input
                                type="checkbox"
                                className="sr-only peer"
                                checked={!!formData.followUpEnabled && formData.followUpEnabled !== '0' && formData.followUpEnabled !== 0}
                                onChange={e => {
                                    setFormData({ ...formData, followUpEnabled: e.target.checked ? 1 : 0 });
                                    setSaved(false);
                                }}
                            />
                            <div className="w-11 h-6 bg-[#2a2e3a] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[#00c2ff]"></div>
                        </label>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Задержка (часов)</label>
                            <input
                                name="followUpDelay"
                                type="number"
                                min="1"
                                max="720"
                                value={formData.followUpDelay || '48'}
                                onChange={handleChange}
                                className="input"
                                placeholder="48"
                            />
                            <p className="text-xs text-[#8b8fa3] mt-1">Через сколько часов молчания отправить сообщение. По умолчанию: 48ч</p>
                        </div>
                        <div>
                            <label className="label">Текст сообщения</label>
                            <textarea
                                name="followUpText"
                                value={formData.followUpText || 'Добрый день! Остались ли у вас вопросы? Буду рад помочь 😊'}
                                onChange={handleChange}
                                rows={3}
                                className="input h-auto"
                                placeholder="Добрый день! Остались ли у вас вопросы?"
                            />
                            <p className="text-xs text-[#8b8fa3] mt-1">Мягкое напоминание. Отправляется один раз за период молчания</p>
                        </div>
                    </div>

                    {(!!formData.followUpEnabled && formData.followUpEnabled !== '0' && formData.followUpEnabled !== 0) && (
                        <div className="mt-4 bg-amber-500/5 border border-amber-500/20 rounded-xl px-4 py-3 flex items-start gap-2.5">
                            <Bell size={14} className="text-amber-400 flex-shrink-0 mt-0.5" />
                            <p className="text-xs text-amber-300/80">
                                Авто фоллоу-ап <strong>включён</strong>. Бот будет автоматически писать лидам, которые молчат более {formData.followUpDelay || 48} часов
                                (кроме лидов во статусе «Успешно» / «Отказ»).
                            </p>
                        </div>
                    )}
                </Section>

                {/* ========== PUSH NOTIFICATIONS ========== */}
                <Section title="Push-уведомления" subtitle="Браузерные уведомления о новых лидах и запросах помощи" icon={<Bell size={20} className="text-blue-400" />}>
                    <p className="text-xs text-[#8b8fa3] mb-4">
                        При первом открытии сайта браузер попросит разрешение на уведомления. После подтверждения
                        вы будете получать мгновенные уведомления о новых лидах и запросах <code className="bg-[#22262f] px-1 rounded">human_help</code> от ИИ.
                    </p>
                    <div className="flex items-center gap-3">
                        <button
                            disabled={pushTestLoading}
                            onClick={async () => {
                                setPushTestLoading(true);
                                setPushTestResult(null);
                                try {
                                    await testPushNotification(currentInstanceId || undefined);
                                    setPushTestResult('✅ Тестовое push-уведомление отправлено!');
                                } catch {
                                    setPushTestResult('❌ Ошибка. Убедитесь что уведомления разрешены в браузере.');
                                }
                                setPushTestLoading(false);
                                setTimeout(() => setPushTestResult(null), 4000);
                            }}
                            className="flex items-center gap-2 text-sm px-4 py-2.5 bg-blue-500/10 text-blue-400 rounded-lg hover:bg-blue-500/20 transition-all disabled:opacity-50 border border-blue-500/20"
                        >
                            {pushTestLoading ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                            Отправить тест
                        </button>
                        {pushTestResult && (
                            <span className="text-sm text-[#8b8fa3]">{pushTestResult}</span>
                        )}
                    </div>
                    <div className="mt-4 bg-blue-500/5 border border-blue-500/15 rounded-xl px-4 py-3">
                        <p className="text-xs text-blue-300/80">
                            💡 Если кнопка не работает — откройте настройки браузера и проверьте что уведомления для этого сайта
                            <strong> разрешены</strong>. После разрешения обновите страницу.
                        </p>
                    </div>
                </Section>
            </div>
        </div>
    );
}

// ===================== Status Badge =====================

function StatusBadge({ state }: { state: ConnectionState }) {
    const configs: Record<ConnectionState, { label: string; color: string; bg: string; icon: React.ReactNode }> = {
        notConfigured: { label: 'Не настроено', color: 'text-[#8b8fa3]', bg: 'bg-[#8b8fa3]/10', icon: <AlertCircle size={12} /> },
        loading: { label: 'Загрузка...', color: 'text-blue-400', bg: 'bg-blue-400/10', icon: <Loader2 size={12} className="animate-spin" /> },
        authorized: { label: 'Авторизован', color: 'text-[#00c2ff]', bg: 'bg-[#00c2ff]/10', icon: <CheckCircle size={12} /> },
        notAuthorized: { label: 'Не авторизован', color: 'text-[#f59e0b]', bg: 'bg-[#f59e0b]/10', icon: <QrCode size={12} /> },
        blocked: { label: 'Заблокирован', color: 'text-red-400', bg: 'bg-red-500/10', icon: <AlertCircle size={12} /> },
        starting: { label: 'Запускается...', color: 'text-blue-400', bg: 'bg-blue-400/10', icon: <Loader2 size={12} className="animate-spin" /> },
        yellowCard: { label: 'Предупреждение', color: 'text-[#f59e0b]', bg: 'bg-[#f59e0b]/10', icon: <AlertCircle size={12} /> },
        sleepMode: { label: 'Спящий режим', color: 'text-[#8b8fa3]', bg: 'bg-[#8b8fa3]/10', icon: <Power size={12} /> },
        error: { label: 'Ошибка', color: 'text-red-400', bg: 'bg-red-500/10', icon: <AlertCircle size={12} /> },
    };
    const cfg = configs[state] || configs.error;

    return (
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${cfg.color} ${cfg.bg} px-3 py-1.5 rounded-full border border-current/20`}>
            {cfg.icon}
            {cfg.label}
        </span>
    );
}

// ===================== Section =====================

function Section({ title, subtitle, icon, children }: { title: string, subtitle: string, icon: React.ReactNode, children: React.ReactNode }) {
    return (
        <div className="card">
            <div className="card-header">
                {icon}
                <div>
                    <h2 className="font-semibold text-white">{title}</h2>
                    <p className="text-xs text-[#8b8fa3]">{subtitle}</p>
                </div>
            </div>
            <div className="card-body">
                {children}
            </div>
        </div>
    );
}
