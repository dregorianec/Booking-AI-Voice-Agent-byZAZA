import { useState } from 'react';
import { useInstance } from '../context/InstanceContext';
import { simulateChat } from '../api';
import { Send, Bot, User, Trash2 } from 'lucide-react';

export default function Simulator() {
    const { currentInstanceId } = useInstance();
    const [messages, setMessages] = useState<{ role: string, content: string }[]>([]);
    const [input, setInput] = useState('');
    const [loading, setLoading] = useState(false);

    const handleSend = async () => {
        if (!input.trim() || !currentInstanceId) return;

        const userMsg = { role: 'user', content: input };
        setMessages(prev => [...prev, userMsg]);
        setInput('');
        setLoading(true);

        try {
            const history = messages.concat(userMsg);
            const res = await simulateChat({
                message: input,
                history: history,
                instanceId: currentInstanceId
            });

            if (res.success) {
                const reply = typeof res.response === 'object' ? res.response.reply : res.response;
                setMessages(prev => [...prev, { role: 'assistant', content: reply || 'Пустой ответ' }]);
            } else {
                setMessages(prev => [...prev, { role: 'assistant', content: '❌ Ошибка: ' + (res.error || 'Неизвестная ошибка') }]);
            }
        } catch (e: any) {
            setMessages(prev => [...prev, { role: 'assistant', content: '❌ Ошибка сети: ' + (e.message || '') }]);
        }
        setLoading(false);
    };

    const handleClear = () => setMessages([]);

    if (!currentInstanceId) {
        return (
            <div className="flex items-center justify-center h-full">
                <p className="text-neu-muted">Выберите бизнес для тестирования</p>
            </div>
        );
    }

    return (
        <div className="flex flex-col h-[calc(100vh-3rem)] max-w-3xl mx-auto">
            <div className="flex justify-between items-center mb-4">
                <div>
                    <h1 className="text-2xl font-bold text-neu-text">Симулятор чата</h1>
                    <p className="text-neu-muted text-sm mt-1">Проверьте работу бота перед запуском</p>
                </div>
                {messages.length > 0 && (
                    <button onClick={handleClear} className="btn-secondary text-sm">
                        <Trash2 size={16} /> Очистить
                    </button>
                )}
            </div>

            <div className="card flex-1 flex flex-col">
                {/* Messages */}
                <div className="flex-1 overflow-auto p-4 space-y-4">
                    {messages.length === 0 && (
                        <div className="flex flex-col items-center justify-center h-full text-center">
                            <div className="w-16 h-16 bg-neu-surface-2 rounded-2xl flex items-center justify-center mb-4 shadow-neu-raised-sm">
                                <Bot size={32} className="text-neu-muted" />
                            </div>
                            <p className="text-neu-muted text-sm">Напишите сообщение, чтобы начать тестирование</p>
                            <p className="text-neu-dim text-xs mt-1">Бот использует настройки текущего бизнеса</p>
                        </div>
                    )}
                    {messages.map((msg, idx) => (
                        <div key={idx} className={`flex gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                            {msg.role === 'assistant' && (
                                <div className="w-8 h-8 rounded-full bg-accent-2/20 flex items-center justify-center flex-shrink-0 mt-1 shadow-neu-raised-sm">
                                    <Bot size={16} className="text-accent-2" />
                                </div>
                            )}
                            <div className={`max-w-[75%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed transition-all duration-200 ${msg.role === 'user'
                                    ? 'bg-accent text-white rounded-tr-md shadow-neu-raised-sm'
                                    : 'bg-neu-surface-2 text-neu-text rounded-tl-md shadow-neu-raised-sm'
                                }`}>
                                <span className="whitespace-pre-wrap">{msg.content}</span>
                            </div>
                            {msg.role === 'user' && (
                                <div className="w-8 h-8 rounded-full bg-accent/20 flex items-center justify-center flex-shrink-0 mt-1 shadow-neu-raised-sm">
                                    <User size={16} className="text-accent" />
                                </div>
                            )}
                        </div>
                    ))}
                    {loading && (
                        <div className="flex gap-2 items-center">
                            <div className="w-8 h-8 rounded-full bg-accent-2/20 flex items-center justify-center flex-shrink-0 shadow-neu-raised-sm">
                                <Bot size={16} className="text-accent-2" />
                            </div>
                            <div className="bg-neu-surface-2 rounded-2xl rounded-tl-md px-4 py-3 shadow-neu-raised-sm">
                                <div className="flex gap-1">
                                    <div className="w-2 h-2 bg-neu-muted rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></div>
                                    <div className="w-2 h-2 bg-neu-muted rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></div>
                                    <div className="w-2 h-2 bg-neu-muted rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Input */}
                <div className="p-4 flex gap-3" style={{ borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                    <input
                        className="flex-1 input"
                        value={input}
                        onChange={e => setInput(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleSend()}
                        placeholder="Напишите сообщение..."
                        disabled={loading}
                    />
                    <button onClick={handleSend} disabled={loading || !input.trim()} className="btn-primary px-4">
                        <Send size={18} />
                    </button>
                </div>
            </div>
        </div>
    );
}
