import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useInstance } from '../context/InstanceContext';
import { getClientProfile, buildClientProfile, getOptimalContactTime, generateOffer, getDynamicPricing, getMessages } from '../api';
import { User, Brain, Clock, Gift, DollarSign, ArrowLeft, Loader2, AlertCircle, RefreshCw, TrendingUp, Heart, MessageSquare } from 'lucide-react';

interface Profile {
    needs: string;
    budget: string;
    objections: string;
    interests: string;
    communicationStyle: string;
    decisionSpeed: string;
    sentimentScore: number;
    conversionProbability: number;
    language: string;
    lastProfileUpdate: string;
}

interface ContactTimeData {
    bestSlots: { day: string; hour: number; score: number; responseCount: number }[];
    confidence: number;
}

interface Offer {
    offerText: string;
    discount: number;
    validUntil: string;
    reasoning: string;
    profile?: any;
    error?: string;
}

interface Pricing {
    discount: number;
    label: string;
    reasoning: string;
    appliedRules: string[];
}

export default function ClientProfile() {
    const { chatId: rawChatId } = useParams<{ chatId: string }>();
    const chatId = decodeURIComponent(rawChatId || '');
    const navigate = useNavigate();
    const { currentInstanceId } = useInstance();

    const [profile, setProfile] = useState<Profile | null>(null);
    const [contactTime, setContactTime] = useState<ContactTimeData | null>(null);
    const [offer, setOffer] = useState<Offer | null>(null);
    const [pricing, setPricing] = useState<Pricing | null>(null);
    const [messageCount, setMessageCount] = useState(0);

    const [loadingProfile, setLoadingProfile] = useState(false);
    const [buildingProfile, setBuildingProfile] = useState(false);
    const [loadingOffer, setLoadingOffer] = useState(false);

    useEffect(() => {
        if (!currentInstanceId || !chatId) return;
        loadAll();
    }, [currentInstanceId, chatId]);

    const loadAll = async () => {
        if (!currentInstanceId || !chatId) return;
        setLoadingProfile(true);
        try {
            const [profRes, ctRes, priceRes, msgRes] = await Promise.all([
                getClientProfile(currentInstanceId, chatId).catch(() => ({ success: false })),
                getOptimalContactTime(currentInstanceId, chatId).catch(() => ({ success: false })),
                getDynamicPricing(currentInstanceId, chatId).catch(() => ({ success: false })),
                getMessages(currentInstanceId, chatId).catch(() => ({ success: false, messages: [] })),
            ]);
            if (profRes.success && profRes.profile) setProfile(profRes.profile);
            if (ctRes.success && ctRes.data) setContactTime(ctRes.data);
            if (priceRes.success && priceRes.pricing) setPricing(priceRes.pricing);
            if (msgRes.success) setMessageCount(msgRes.messages?.length || 0);
        } catch (e) { console.error(e); }
        setLoadingProfile(false);
    };

    const handleBuildProfile = async () => {
        if (!currentInstanceId || !chatId) return;
        setBuildingProfile(true);
        try {
            const res = await buildClientProfile(currentInstanceId, chatId);
            if (res.success && res.profile) setProfile(res.profile);
        } catch (e) { console.error(e); }
        setBuildingProfile(false);
    };

    const handleGenerateOffer = async () => {
        if (!currentInstanceId || !chatId) return;
        setLoadingOffer(true);
        try {
            const res = await generateOffer(currentInstanceId, chatId);
            if (res.success) setOffer(res.offer);
        } catch (e) { console.error(e); }
        setLoadingOffer(false);
    };

    if (!currentInstanceId) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-center">
                <AlertCircle size={40} className="text-neu-muted mb-4" />
                <h2 className="text-xl font-bold text-neu-text mb-2">Выберите бизнес</h2>
            </div>
        );
    }

    const sentimentColor = profile
        ? profile.sentimentScore > 0.6 ? '#22c55e' : profile.sentimentScore > 0.4 ? '#f59e0b' : '#ef4444'
        : '#a0a0a8';

    const convColor = profile
        ? profile.conversionProbability > 60 ? '#22c55e' : profile.conversionProbability > 30 ? '#f59e0b' : '#ef4444'
        : '#a0a0a8';

    return (
        <div className="max-w-4xl mx-auto pb-10">
            {/* Header */}
            <div className="flex items-center gap-3 mb-6">
                <button onClick={() => navigate(-1)} className="p-2 hover:bg-neu-surface-2 rounded-xl text-neu-muted hover:text-neu-text transition-all hover:shadow-neu-raised-sm">
                    <ArrowLeft size={20} />
                </button>
                <div>
                    <h1 className="text-2xl font-bold text-neu-text flex items-center gap-2">
                        <User size={24} className="text-accent-2" />
                        Профиль клиента
                    </h1>
                    <p className="text-neu-muted text-sm mt-0.5 font-mono">{chatId.replace('@c.us', '')}</p>
                </div>
                <div className="ml-auto flex gap-2">
                    <button onClick={handleBuildProfile} disabled={buildingProfile}
                        className="btn-secondary text-sm"
                        style={{ color: '#6c5ce7' }}>
                        {buildingProfile ? <Loader2 size={16} className="animate-spin" /> : <Brain size={16} />}
                        {profile ? 'Обновить профиль' : 'Построить профиль'}
                    </button>
                    <button onClick={loadAll} disabled={loadingProfile} className="p-2 hover:bg-neu-surface-2 rounded-xl text-neu-muted hover:text-neu-text transition-all hover:shadow-neu-raised-sm">
                        <RefreshCw size={16} className={loadingProfile ? 'animate-spin' : ''} />
                    </button>
                </div>
            </div>

            {loadingProfile && !profile && (
                <div className="flex justify-center py-12"><Loader2 size={28} className="animate-spin text-accent-2" /></div>
            )}

            {!profile && !loadingProfile && (
                <div className="text-center py-16 rounded-xl neu-inset" style={{ border: '2px dashed rgba(255,255,255,0.06)' }}>
                    <Brain size={48} className="mx-auto text-neu-dim mb-4" />
                    <h3 className="text-lg font-semibold text-neu-text mb-2">Профиль не построен</h3>
                    <p className="text-sm text-neu-muted mb-4">
                        {messageCount < 3
                            ? `Недостаточно сообщений (${messageCount}/3). Нужно минимум 3 сообщения для анализа.`
                            : 'Нажмите «Построить профиль» для AI-анализа переписки.'}
                    </p>
                    {messageCount >= 3 && (
                        <button onClick={handleBuildProfile} disabled={buildingProfile} className="btn-primary mx-auto">
                            {buildingProfile ? <Loader2 size={16} className="animate-spin" /> : <Brain size={16} />}
                            Построить Digital Twin
                        </button>
                    )}
                </div>
            )}

            {profile && (
                <div className="space-y-6">
                    {/* Main stats row */}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <MiniCard icon={<Heart size={18} />} label="Sentiment" value={`${Math.round(profile.sentimentScore * 100)}%`} color={sentimentColor} />
                        <MiniCard icon={<TrendingUp size={18} />} label="Конверсия" value={`${Math.round(profile.conversionProbability)}%`} color={convColor} />
                        <MiniCard icon={<MessageSquare size={18} />} label="Стиль" value={profile.communicationStyle === 'formal' ? 'Формальный' : profile.communicationStyle === 'emotional' ? 'Эмоциональный' : 'Обычный'} color="#8b5cf6" />
                        <MiniCard icon={<Clock size={18} />} label="Решения" value={profile.decisionSpeed === 'fast' ? 'Быстро' : profile.decisionSpeed === 'slow' ? 'Медленно' : 'Средне'} color="#3b82f6" />
                    </div>

                    {/* Profile details */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="card"><div className="card-header"><h3 className="font-semibold text-neu-text">🎯 Потребности</h3></div>
                            <div className="card-body"><p className="text-sm text-neu-text">{profile.needs || 'Не выявлены'}</p></div></div>
                        <div className="card"><div className="card-header"><h3 className="font-semibold text-neu-text">💰 Бюджет</h3></div>
                            <div className="card-body"><p className="text-sm text-neu-text">{profile.budget || 'Не указан'}</p></div></div>
                        <div className="card"><div className="card-header"><h3 className="font-semibold text-neu-text">⚠️ Возражения</h3></div>
                            <div className="card-body"><p className="text-sm text-neu-text">{profile.objections || 'Нет'}</p></div></div>
                        <div className="card"><div className="card-header"><h3 className="font-semibold text-neu-text">💡 Интересы</h3></div>
                            <div className="card-body">
                                {(() => {
                                    let interests: string[] = [];
                                    try { interests = JSON.parse(profile.interests || '[]'); } catch { interests = []; }
                                    return interests.length > 0 ? (
                                        <div className="flex flex-wrap gap-1.5">
                                            {interests.map((i: string, idx: number) => (
                                                <span key={idx} className="px-2.5 py-1 rounded-full text-xs font-semibold shadow-neu-raised-sm"
                                                    style={{ color: '#6c5ce7', background: 'rgba(108,92,231,0.1)' }}>{i}</span>
                                            ))}
                                        </div>
                                    ) : <p className="text-sm text-neu-muted">Не определены</p>;
                                })()}
                            </div></div>
                    </div>

                    {/* Optimal Contact Time */}
                    {contactTime && contactTime.bestSlots && contactTime.bestSlots.length > 0 && (
                        <div className="card">
                            <div className="card-header flex items-center gap-2">
                                <Clock size={18} className="text-accent" />
                                <h3 className="font-semibold text-neu-text">Лучшее время для связи</h3>
                                <span className="text-xs text-neu-muted ml-auto">Точность: {contactTime.confidence}%</span>
                            </div>
                            <div className="card-body">
                                <div className="grid grid-cols-3 gap-3">
                                    {contactTime.bestSlots.map((slot, idx) => (
                                        <div key={idx} className="rounded-xl p-3 text-center shadow-neu-inset-sm bg-neu-base">
                                            <p className="text-lg font-bold text-neu-text">{slot.day}</p>
                                            <p className="text-2xl font-bold text-accent">{slot.hour}:00</p>
                                            <p className="text-[10px] text-neu-muted mt-1">{slot.responseCount} ответов</p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Dynamic Pricing */}
                    {pricing && (
                        <div className="card">
                            <div className="card-header flex items-center gap-2">
                                <DollarSign size={18} className="text-green-400" />
                                <h3 className="font-semibold text-neu-text">Динамическое ценообразование</h3>
                            </div>
                            <div className="card-body">
                                <div className="flex items-center gap-4">
                                    <div className="text-center">
                                        <p className="text-3xl font-bold" style={{ color: pricing.discount > 0 ? '#22c55e' : '#a0a0a8' }}>
                                            {pricing.discount > 0 ? `-${pricing.discount}%` : '0%'}
                                        </p>
                                        <p className="text-xs text-neu-muted">Скидка</p>
                                    </div>
                                    <div className="flex-1">
                                        <p className="text-sm text-neu-text">{pricing.label}</p>
                                        <p className="text-xs text-neu-muted mt-1">{pricing.reasoning}</p>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Generate Offer */}
                    <div className="card">
                        <div className="card-header flex items-center gap-2">
                            <Gift size={18} className="text-pink-400" />
                            <h3 className="font-semibold text-neu-text">Персональное предложение</h3>
                        </div>
                        <div className="card-body">
                            {!offer ? (
                                <button onClick={handleGenerateOffer} disabled={loadingOffer}
                                    className="btn-secondary text-sm" style={{ color: '#ec4899' }}>
                                    {loadingOffer ? <Loader2 size={16} className="animate-spin" /> : <Gift size={16} />}
                                    Сгенерировать КП
                                </button>
                            ) : (
                                <div className="space-y-3">
                                    {offer.error ? (
                                        <p className="text-sm text-red-400">{offer.error}</p>
                                    ) : (
                                        <>
                                            <div className="rounded-xl p-4 shadow-neu-inset-sm bg-neu-base" style={{ borderLeft: '3px solid #ec4899' }}>
                                                <p className="text-sm text-neu-text leading-relaxed">{offer.offerText}</p>
                                            </div>
                                            {offer.discount > 0 && <p className="text-xs text-green-400">Скидка: {offer.discount}%</p>}
                                            {offer.reasoning && <p className="text-xs text-neu-muted">💡 {offer.reasoning}</p>}
                                            <button onClick={handleGenerateOffer} disabled={loadingOffer}
                                                className="flex items-center gap-2 text-xs text-pink-400 hover:text-pink-300 transition-colors">
                                                {loadingOffer ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                                                Перегенерировать
                                            </button>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Last update */}
                    {profile.lastProfileUpdate && (
                        <p className="text-xs text-neu-dim text-center">
                            Профиль обновлён: {new Date(profile.lastProfileUpdate).toLocaleString('ru-RU')}
                        </p>
                    )}
                </div>
            )}
        </div>
    );
}

function MiniCard({ icon, label, value, color }: { icon: React.ReactNode; label: string; value: string; color: string }) {
    return (
        <div className="card p-4 hover:shadow-neu-hover transition-all duration-300">
            <div className="flex items-center gap-2 mb-2">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center shadow-neu-inset-sm"
                    style={{ backgroundColor: color + '12', color }}>{icon}</div>
            </div>
            <p className="text-lg font-bold text-neu-text">{value}</p>
            <p className="text-xs text-neu-muted">{label}</p>
        </div>
    );
}
