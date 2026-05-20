import { useState, useEffect } from 'react';
import { useInstance } from '../context/InstanceContext';
import { getChannelStatus, testTelegram, testEmail, testVk, testMax, updateInstance } from '../api';
import { Radio, MessageCircle, Mail, Send, CheckCircle, AlertCircle, Loader2, RefreshCw, Wifi, Hash, Zap } from 'lucide-react';

interface ChannelStatusData {
    whatsapp: boolean;
    telegram: boolean;
    email: boolean;
    vk: boolean;
    max: boolean;
    telegramBotUsername?: string;
    emailAddress?: string;
    vkGroupName?: string;
    maxBotName?: string;
    maxBotUsername?: string;
}

export default function Channels() {
    const { instances, currentInstanceId, refreshInstances } = useInstance();
    const currentInstance = instances.find(i => i.id === currentInstanceId);
    const [channels, setChannels] = useState<ChannelStatusData | null>(null);
    const [loading, setLoading] = useState(false);
    const [testingTg, setTestingTg] = useState(false);
    const [testingEmail, setTestingEmail] = useState(false);
    const [testingVk, setTestingVk] = useState(false);
    const [testingMax, setTestingMax] = useState(false);
    const [tgResult, setTgResult] = useState<string | null>(null);
    const [emailResult, setEmailResult] = useState<string | null>(null);
    const [vkResult, setVkResult] = useState<string | null>(null);
    const [maxResult, setMaxResult] = useState<string | null>(null);

    useEffect(() => {
        if (currentInstanceId) loadChannels();
    }, [currentInstanceId]);

    const loadChannels = async () => {
        if (!currentInstanceId) return;
        setLoading(true);
        try {
            const res = await getChannelStatus(currentInstanceId);
            if (res.success) setChannels(res.channels);
        } catch (e) { console.error(e); }
        setLoading(false);
    };

    const handleTestTelegram = async () => {
        if (!currentInstanceId) return;
        setTestingTg(true); setTgResult(null);
        try {
            const res = await testTelegram(currentInstanceId);
            setTgResult(res.success ? 'Бот запущен!' : 'Ошибка запуска');
            loadChannels();
        } catch (e: any) { setTgResult(e.response?.data?.error || 'Ошибка'); }
        setTestingTg(false);
    };

    const handleTestEmail = async () => {
        if (!currentInstanceId) return;
        setTestingEmail(true); setEmailResult(null);
        try {
            const res = await testEmail(currentInstanceId);
            setEmailResult(res.success ? 'SMTP подключён!' : res.error || 'Ошибка');
            loadChannels();
        } catch (e: any) { setEmailResult(e.response?.data?.error || 'Ошибка'); }
        setTestingEmail(false);
    };

    const handleTestVk = async () => {
        if (!currentInstanceId) return;
        setTestingVk(true); setVkResult(null);
        try {
            const res = await testVk(currentInstanceId);
            setVkResult(res.success ? 'Бот запущен!' : 'Ошибка запуска');
            loadChannels();
        } catch (e: any) { setVkResult(e.response?.data?.error || 'Ошибка'); }
        setTestingVk(false);
    };

    const handleTestMax = async () => {
        if (!currentInstanceId) return;
        setTestingMax(true); setMaxResult(null);
        try {
            const res = await testMax(currentInstanceId);
            setMaxResult(res.success ? 'Бот запущен!' : 'Ошибка запуска');
            loadChannels();
        } catch (e: any) { setMaxResult(e.response?.data?.error || 'Ошибка'); }
        setTestingMax(false);
    };

    if (!currentInstanceId) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-center">
                <AlertCircle size={40} className="text-neu-muted mb-4" />
                <h2 className="text-xl font-bold text-neu-text mb-2">Выберите бизнес</h2>
            </div>
        );
    }

    return (
        <div className="max-w-4xl mx-auto pb-10">
            <div className="flex justify-between items-center mb-8">
                <div>
                    <h1 className="text-2xl font-bold text-neu-text flex items-center gap-3">
                        <Radio size={28} className="text-accent" />
                        Каналы коммуникаций
                    </h1>
                    <p className="text-neu-muted mt-1 text-sm">Омниканальный хаб: WhatsApp, Telegram, Email, VK, MAX</p>
                </div>
                <button onClick={loadChannels} disabled={loading} className="flex items-center gap-2 text-sm text-neu-muted hover:text-neu-text transition-colors">
                    <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Обновить
                </button>
            </div>

            {loading && !channels && (
                <div className="flex justify-center py-12"><Loader2 size={28} className="animate-spin text-accent" /></div>
            )}

            {channels && (
                <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-5 mb-8">
                    <ChannelCard name="WhatsApp" icon={<MessageCircle size={24} />} color="#25D366"
                        connected={channels.whatsapp} detail={channels.whatsapp ? 'Green-API подключён' : 'Не настроен'} configLink="/integrations" />
                    <ChannelCard name="Telegram" icon={<Send size={24} />} color="#0088cc"
                        connected={channels.telegram} detail={channels.telegram ? `@${channels.telegramBotUsername || 'bot'}` : 'Не настроен'}
                        onTest={handleTestTelegram} testing={testingTg} testResult={tgResult} />
                    <ChannelCard name="Email" icon={<Mail size={24} />} color="#EA4335"
                        connected={channels.email} detail={channels.email ? (channels.emailAddress || 'SMTP настроен') : 'Не настроен'}
                        onTest={handleTestEmail} testing={testingEmail} testResult={emailResult} />
                    <ChannelCard name="ВКонтакте" icon={<Hash size={24} />} color="#4C75A3"
                        connected={channels.vk} detail={channels.vk ? (channels.vkGroupName || 'Бот активен') : 'Не настроен'}
                        onTest={handleTestVk} testing={testingVk} testResult={vkResult} />
                    <ChannelCard name="MAX" icon={<Zap size={24} />} color="#FF6600"
                        connected={channels.max} detail={channels.max ? (channels.maxBotName || 'Бот активен') : 'Не настроен'}
                        onTest={handleTestMax} testing={testingMax} testResult={maxResult} />
                </div>
            )}

            {/* Configuration sections */}
            <div className="space-y-6">
                {/* Telegram Config */}
                <div className="card">
                    <div className="card-header flex items-center gap-2">
                        <Send size={18} className="text-[#0088cc]" />
                        <h3 className="font-semibold text-neu-text">Настройка Telegram</h3>
                    </div>
                    <div className="card-body space-y-4">
                        <p className="text-xs text-neu-muted">
                            1. Создайте бота через <strong className="text-neu-text">@BotFather</strong> в Telegram
                            2. Скопируйте токен и вставьте ниже
                            3. Нажмите «Тест» для проверки
                        </p>
                        <div>
                            <label className="label">Telegram Bot Token</label>
                            <input className="input" type="password" placeholder="123456789:ABCDefgh..."
                                defaultValue={currentInstance?.telegramBotToken || ''}
                                onBlur={async (e) => {
                                    if (currentInstanceId && e.target.value !== (currentInstance?.telegramBotToken || '')) {
                                        await updateInstance(currentInstanceId, { telegramBotToken: e.target.value });
                                        refreshInstances();
                                    }
                                }} />
                        </div>
                    </div>
                </div>

                {/* Email Config */}
                <div className="card">
                    <div className="card-header flex items-center gap-2">
                        <Mail size={18} className="text-[#EA4335]" />
                        <h3 className="font-semibold text-neu-text">Настройка Email</h3>
                    </div>
                    <div className="card-body space-y-4">
                        <p className="text-xs text-neu-muted">Настройте SMTP для отправки и IMAP для получения email-ов</p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div><label className="label">SMTP Host</label>
                                <input className="input" placeholder="smtp.gmail.com" defaultValue={currentInstance?.emailSmtpHost || ''}
                                    onBlur={async (e) => { if (currentInstanceId) { await updateInstance(currentInstanceId, { emailSmtpHost: e.target.value }); refreshInstances(); } }} /></div>
                            <div><label className="label">SMTP Port</label>
                                <input className="input" placeholder="587" defaultValue={currentInstance?.emailSmtpPort || '587'}
                                    onBlur={async (e) => { if (currentInstanceId) { await updateInstance(currentInstanceId, { emailSmtpPort: e.target.value }); refreshInstances(); } }} /></div>
                            <div><label className="label">Email (логин)</label>
                                <input className="input" placeholder="your@email.com" defaultValue={currentInstance?.emailSmtpUser || ''}
                                    onBlur={async (e) => { if (currentInstanceId) { await updateInstance(currentInstanceId, { emailSmtpUser: e.target.value }); refreshInstances(); } }} /></div>
                            <div><label className="label">Пароль / App Password</label>
                                <input className="input" type="password" placeholder="••••••••" defaultValue={currentInstance?.emailSmtpPass || ''}
                                    onBlur={async (e) => { if (currentInstanceId) { await updateInstance(currentInstanceId, { emailSmtpPass: e.target.value }); refreshInstances(); } }} /></div>
                            <div><label className="label">IMAP Host</label>
                                <input className="input" placeholder="imap.gmail.com" defaultValue={currentInstance?.emailImapHost || ''}
                                    onBlur={async (e) => { if (currentInstanceId) { await updateInstance(currentInstanceId, { emailImapHost: e.target.value }); refreshInstances(); } }} /></div>
                            <div><label className="label">IMAP Port</label>
                                <input className="input" placeholder="993" defaultValue={currentInstance?.emailImapPort || '993'}
                                    onBlur={async (e) => { if (currentInstanceId) { await updateInstance(currentInstanceId, { emailImapPort: e.target.value }); refreshInstances(); } }} /></div>
                        </div>
                    </div>
                </div>

                {/* VK Config */}
                <div className="card">
                    <div className="card-header flex items-center gap-2">
                        <Hash size={18} className="text-[#4C75A3]" />
                        <h3 className="font-semibold text-neu-text">Настройка ВКонтакте</h3>
                    </div>
                    <div className="card-body space-y-4">
                        <p className="text-xs text-neu-muted">
                            1. Создайте сообщество (группу) ВКонтакте или используйте существующее<br/>
                            2. Перейдите в Управление → Работа с API → Создать ключ доступа<br/>
                            3. Включите «Сообщения сообщества» в настройках<br/>
                            4. Скопируйте ключ и ID группы ниже, нажмите «Тест»
                        </p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div><label className="label">Токен группы VK</label>
                                <input className="input" type="password" placeholder="vk1.a.xxx..."
                                    defaultValue={currentInstance?.vkGroupToken || ''}
                                    onBlur={async (e) => {
                                        if (currentInstanceId && e.target.value !== (currentInstance?.vkGroupToken || '')) {
                                            await updateInstance(currentInstanceId, { vkGroupToken: e.target.value }); refreshInstances();
                                        }
                                    }} /></div>
                            <div><label className="label">ID группы VK</label>
                                <input className="input" placeholder="123456789"
                                    defaultValue={currentInstance?.vkGroupId || ''}
                                    onBlur={async (e) => {
                                        if (currentInstanceId && e.target.value !== (currentInstance?.vkGroupId || '')) {
                                            await updateInstance(currentInstanceId, { vkGroupId: e.target.value }); refreshInstances();
                                        }
                                    }} /></div>
                        </div>
                    </div>
                </div>

                {/* MAX Config */}
                <div className="card">
                    <div className="card-header flex items-center gap-2">
                        <Zap size={18} className="text-[#FF6600]" />
                        <h3 className="font-semibold text-neu-text">Настройка MAX</h3>
                    </div>
                    <div className="card-body space-y-4">
                        <p className="text-xs text-neu-muted">
                            1. Создайте бота в мессенджере MAX через платформу для партнёров<br/>
                            2. Получите токен бота в разделе Интеграция → Получить токен<br/>
                            3. Вставьте токен ниже и нажмите «Тест»
                        </p>
                        <div><label className="label">Токен бота MAX</label>
                            <input className="input" type="password" placeholder="your-max-bot-token"
                                defaultValue={currentInstance?.maxBotToken || ''}
                                onBlur={async (e) => {
                                    if (currentInstanceId && e.target.value !== (currentInstance?.maxBotToken || '')) {
                                        await updateInstance(currentInstanceId, { maxBotToken: e.target.value }); refreshInstances();
                                    }
                                }} /></div>
                    </div>
                </div>
            </div>
        </div>
    );
}

function ChannelCard({ name, icon, color, connected, detail, configLink, onTest, testing, testResult }: {
    name: string; icon: React.ReactNode; color: string; connected: boolean; detail: string;
    configLink?: string; onTest?: () => void; testing?: boolean; testResult?: string | null;
}) {
    return (
        <div className="card p-5 hover:shadow-neu-hover transition-all duration-300">
            <div className="flex items-center gap-3 mb-4">
                <div className="w-12 h-12 rounded-xl flex items-center justify-center shadow-neu-inset-sm"
                    style={{ backgroundColor: color + '12', color }}>
                    {icon}
                </div>
                <div>
                    <h3 className="text-neu-text font-semibold">{name}</h3>
                    <div className="flex items-center gap-1.5 mt-0.5">
                        <span className={`w-2 h-2 rounded-full ${connected ? 'bg-green-400' : 'bg-orange-400'}`}></span>
                        <span className="text-xs text-neu-muted">{detail}</span>
                    </div>
                </div>
            </div>
            {connected ? (
                <div className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl shadow-neu-raised-sm"
                    style={{ color: '#22c55e', background: 'rgba(34,197,94,0.08)' }}>
                    <CheckCircle size={14} /> Подключён
                </div>
            ) : (
                <div className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl shadow-neu-raised-sm"
                    style={{ color: '#f97316', background: 'rgba(249,115,22,0.08)' }}>
                    <Wifi size={14} /> Не подключён
                </div>
            )}
            {onTest && (
                <button onClick={onTest} disabled={testing}
                    className="mt-3 w-full flex items-center justify-center gap-2 px-3 py-2 text-sm rounded-xl transition-all duration-300 shadow-neu-raised-sm hover:shadow-neu-hover"
                    style={{ color, backgroundColor: color + '10' }}>
                    {testing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                    Тест
                </button>
            )}
            {testResult && (
                <p className={`mt-2 text-xs ${testResult.includes('Ошибка') ? 'text-red-400' : 'text-green-400'}`}>{testResult}</p>
            )}
            {configLink && !connected && (
                <a href={configLink} className="mt-3 block text-center text-xs text-neu-muted hover:text-accent transition-colors">Настроить →</a>
            )}
        </div>
    );
}
