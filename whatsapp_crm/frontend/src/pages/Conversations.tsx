import { useState, useEffect, useRef } from 'react';
import { useInstance } from '../context/InstanceContext';
import { getClients, getMessages } from '../api';
import { MessageSquare, User, Bot, Search, Clock, ChevronRight } from 'lucide-react';

interface Client {
    id: number;
    instanceId: number;
    chatId: string;
    senderName: string;
    leadStatus: string;
    lastMessage: string;
    lastMessageTime: string;
    createdAt: string;
    updatedAt: string;
}

interface Message {
    id: number;
    chatId: string;
    senderName: string;
    content: string;
    role: string;
    aiThought: string | null;
    timestamp: string;
}

const statusLabels: Record<string, { label: string; color: string }> = {
    new: { label: 'Новый', color: '#3b82f6' },
    qualified: { label: 'Квалифицирован', color: '#8b5cf6' },
    audit: { label: 'Аудит', color: '#f59e0b' },
    offer: { label: 'Предложение', color: '#f97316' },
    booked: { label: 'Записан', color: '#22c55e' },
    junk: { label: 'Отказ', color: '#ef4444' },
};

export default function Conversations() {
    const { currentInstanceId } = useInstance();
    const [clients, setClients] = useState<Client[]>([]);
    const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
    const [messages, setMessages] = useState<Message[]>([]);
    const [search, setSearch] = useState('');
    const [loadingClients, setLoadingClients] = useState(false);
    const [loadingMessages, setLoadingMessages] = useState(false);
    const messagesEndRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!currentInstanceId) return;
        loadClients();
        const interval = setInterval(loadClients, 15000);
        return () => clearInterval(interval);
    }, [currentInstanceId]);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const chatParam = params.get('chat');
        if (chatParam) {
            setSelectedChatId(chatParam);
            window.history.replaceState({}, '', '/conversations');
        }
    }, []);

    useEffect(() => {
        if (selectedChatId && currentInstanceId) {
            loadMessages(selectedChatId);
            const interval = setInterval(() => loadMessages(selectedChatId), 5000);
            return () => clearInterval(interval);
        }
    }, [selectedChatId, currentInstanceId]);

    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages]);

    const loadClients = async () => {
        if (!currentInstanceId) return;
        setLoadingClients(true);
        try {
            const data = await getClients(currentInstanceId);
            if (data.success) {
                setClients(data.clients || []);
            }
        } catch (e) {
            console.error('Failed to load clients', e);
        }
        setLoadingClients(false);
    };

    const loadMessages = async (chatId: string) => {
        if (!currentInstanceId) return;
        setLoadingMessages(true);
        try {
            const data = await getMessages(currentInstanceId, chatId);
            if (data.success) {
                setMessages(data.messages || []);
            }
        } catch (e) {
            console.error('Failed to load messages', e);
        }
        setLoadingMessages(false);
    };

    const filteredClients = clients.filter(c =>
        c.senderName.toLowerCase().includes(search.toLowerCase()) ||
        c.chatId.toLowerCase().includes(search.toLowerCase())
    );

    if (!currentInstanceId) {
        return (
            <div className="flex items-center justify-center h-full">
                <p className="text-neu-muted">Выберите бизнес в боковом меню</p>
            </div>
        );
    }

    const selectedClient = clients.find(c => c.chatId === selectedChatId);

    return (
        <div className="flex h-[calc(100vh-3rem)] gap-5 max-w-7xl mx-auto">
            {/* Client List */}
            <div className="w-80 flex-shrink-0 card flex flex-col">
                <div className="p-4" style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                    <h2 className="font-semibold text-neu-text mb-3">Диалоги</h2>
                    <div className="relative">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-neu-muted" />
                        <input
                            className="input pl-9"
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            placeholder="Поиск клиента..."
                        />
                    </div>
                </div>

                <div className="flex-1 overflow-auto">
                    {loadingClients ? (
                        <div className="flex items-center justify-center p-8">
                            <div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" />
                        </div>
                    ) : filteredClients.length === 0 ? (
                        <div className="flex flex-col items-center justify-center p-8 text-center">
                            <MessageSquare size={32} className="text-neu-muted mb-2" />
                            <p className="text-sm text-neu-muted">
                                {search ? 'Ничего не найдено' : 'Нет диалогов'}
                            </p>
                        </div>
                    ) : (
                        filteredClients.map(client => {
                            const st = statusLabels[client.leadStatus] || statusLabels.new;
                            return (
                                <button
                                    key={client.chatId}
                                    onClick={() => setSelectedChatId(client.chatId)}
                                    className={`w-full text-left px-4 py-3 transition-all duration-200 hover:bg-neu-surface-2/50 ${selectedChatId === client.chatId ? 'bg-neu-surface-2/70 shadow-neu-inset-sm' : ''}`}
                                    style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}
                                >
                                    <div className="flex items-center justify-between mb-1">
                                        <span className="font-medium text-neu-text text-sm truncate">{client.senderName}</span>
                                        <ChevronRight size={14} className="text-neu-muted flex-shrink-0" />
                                    </div>
                                    <p className="text-xs text-neu-muted truncate mb-1.5">{client.lastMessage || 'Нет сообщений'}</p>
                                    <div className="flex items-center justify-between">
                                        <span
                                            className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                                            style={{ backgroundColor: st.color + '12', color: st.color }}
                                        >
                                            {st.label}
                                        </span>
                                        {client.lastMessageTime && (
                                            <span className="text-[10px] text-neu-muted flex items-center gap-1">
                                                <Clock size={10} />
                                                {new Date(client.lastMessageTime).toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}
                                            </span>
                                        )}
                                    </div>
                                </button>
                            );
                        })
                    )}
                </div>
            </div>

            {/* Message Pane */}
            <div className="flex-1 card flex flex-col">
                {!selectedChatId ? (
                    <div className="flex flex-col items-center justify-center h-full text-center">
                        <div className="w-16 h-16 bg-neu-surface-2 rounded-2xl flex items-center justify-center mb-4 shadow-neu-raised-sm">
                            <MessageSquare size={32} className="text-neu-muted" />
                        </div>
                        <p className="text-neu-muted text-sm">Выберите диалог слева</p>
                    </div>
                ) : (
                    <>
                        {/* Header */}
                        <div className="px-6 py-4 flex items-center gap-3" style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                            <div className="w-10 h-10 rounded-full bg-accent/10 flex items-center justify-center shadow-neu-raised-sm">
                                <User size={20} className="text-accent" />
                            </div>
                            <div>
                                <p className="font-semibold text-neu-text">{selectedClient?.senderName}</p>
                                <p className="text-xs text-neu-muted">{selectedChatId}</p>
                            </div>
                            {selectedClient && (
                                <span
                                    className="ml-auto text-xs font-semibold px-3 py-1 rounded-full shadow-neu-raised-sm"
                                    style={{
                                        backgroundColor: (statusLabels[selectedClient.leadStatus]?.color || '#3b82f6') + '12',
                                        color: statusLabels[selectedClient.leadStatus]?.color || '#3b82f6'
                                    }}
                                >
                                    {statusLabels[selectedClient.leadStatus]?.label || selectedClient.leadStatus}
                                </span>
                            )}
                        </div>

                        {/* Messages */}
                        <div className="flex-1 overflow-auto p-4 space-y-3">
                            {loadingMessages ? (
                                <div className="flex items-center justify-center h-full">
                                    <div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" />
                                </div>
                            ) : messages.length === 0 ? (
                                <div className="flex items-center justify-center h-full">
                                    <p className="text-sm text-neu-muted">Нет сообщений</p>
                                </div>
                            ) : (
                                messages.map(msg => (
                                    <div key={msg.id} className={`flex gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                                        {msg.role === 'assistant' && (
                                            <div className="w-7 h-7 rounded-full bg-accent-2/20 flex items-center justify-center flex-shrink-0 mt-1">
                                                <Bot size={14} className="text-accent-2" />
                                            </div>
                                        )}
                                        <div className={`max-w-[70%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${msg.role === 'user'
                                            ? 'bg-accent text-white rounded-tr-md shadow-neu-raised-sm'
                                            : 'bg-neu-surface-2 text-neu-text rounded-tl-md shadow-neu-raised-sm'
                                            }`}>
                                            <span className="whitespace-pre-wrap">{msg.content}</span>
                                            {msg.role === 'assistant' && msg.aiThought && (
                                                <div className="mt-2 pt-2" style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                                                    <p className="text-[10px] text-accent-2 flex items-center gap-1">🧠 Мышление ИИ:</p>
                                                    <p className="text-[10px] text-neu-dim mt-0.5 italic">{msg.aiThought}</p>
                                                </div>
                                            )}
                                            <p className={`text-[10px] mt-1 ${msg.role === 'user' ? 'text-white/60' : 'text-neu-muted'}`}>
                                                {new Date(msg.timestamp).toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
                                            </p>
                                        </div>
                                        {msg.role === 'user' && (
                                            <div className="w-7 h-7 rounded-full bg-accent/20 flex items-center justify-center flex-shrink-0 mt-1">
                                                <User size={14} className="text-accent" />
                                            </div>
                                        )}
                                    </div>
                                ))
                            )}
                            <div ref={messagesEndRef} />
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
