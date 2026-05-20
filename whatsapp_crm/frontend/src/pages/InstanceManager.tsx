import { useState } from 'react';
import { useInstance } from '../context/InstanceContext';
import { createInstance, deleteInstance } from '../api';
import { Plus, Building2, Power, Trash2, PowerOff } from 'lucide-react';

export default function InstanceManager() {
    const { instances, refreshInstances } = useInstance();
    const [isCreating, setIsCreating] = useState(false);
    const [newName, setNewName] = useState('');
    const [creating, setCreating] = useState(false);
    const [deleting, setDeleting] = useState<number | null>(null);

    const handleCreate = async () => {
        if (!newName.trim()) return;
        setCreating(true);
        try {
            await createInstance({ name: newName.trim() });
            await refreshInstances();
            setNewName('');
            setIsCreating(false);
        } catch (e) {
            alert('Ошибка при создании');
        }
        setCreating(false);
    };

    const handleDelete = async (id: number, name: string) => {
        if (!confirm(`Удалить бизнес "${name}" и все его данные (клиенты, сообщения, история)?`)) return;
        setDeleting(id);
        try {
            await deleteInstance(id);
            await refreshInstances();
        } catch (e) {
            alert('Ошибка при удалении');
        }
        setDeleting(null);
    };

    return (
        <div className="max-w-4xl mx-auto">
            <div className="flex justify-between items-center mb-8">
                <div>
                    <h1 className="text-2xl font-bold text-neu-text">Бизнесы</h1>
                    <p className="text-neu-muted text-sm mt-1">Управление вашими подключёнными бизнесами</p>
                </div>
                <button onClick={() => setIsCreating(true)} className="btn-primary">
                    <Plus size={18} /> Добавить бизнес
                </button>
            </div>

            {/* Create Form */}
            {isCreating && (
                <div className="card mb-6">
                    <div className="card-header">
                        <Building2 size={18} className="text-accent" />
                        <span className="font-medium text-neu-text">Новый бизнес</span>
                    </div>
                    <div className="card-body flex gap-3 items-end">
                        <div className="flex-1">
                            <label className="label">Название</label>
                            <input
                                className="input"
                                value={newName}
                                onChange={e => setNewName(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && handleCreate()}
                                placeholder="Например: Салон «Beauty»"
                                autoFocus
                            />
                        </div>
                        <button onClick={handleCreate} disabled={creating || !newName.trim()} className="btn-primary h-[46px]">
                            {creating ? 'Создание...' : 'Создать'}
                        </button>
                        <button onClick={() => { setIsCreating(false); setNewName(''); }} className="btn-secondary h-[46px]">
                            Отмена
                        </button>
                    </div>
                </div>
            )}

            {/* Table */}
            {instances.length === 0 ? (
                <div className="card">
                    <div className="card-body flex flex-col items-center justify-center py-16">
                        <div className="w-16 h-16 bg-neu-surface-2 rounded-2xl flex items-center justify-center mb-4 shadow-neu-raised-sm">
                            <Building2 size={32} className="text-neu-muted" />
                        </div>
                        <p className="text-neu-muted">У вас пока нет бизнесов</p>
                        <p className="text-xs text-neu-dim mt-1">Нажмите «Добавить бизнес» чтобы начать</p>
                    </div>
                </div>
            ) : (
                <div className="card">
                    <table className="w-full text-left">
                        <thead>
                            <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                                <th className="px-6 py-4 font-medium text-neu-muted text-xs uppercase tracking-wider">ID</th>
                                <th className="px-6 py-4 font-medium text-neu-muted text-xs uppercase tracking-wider">Название</th>
                                <th className="px-6 py-4 font-medium text-neu-muted text-xs uppercase tracking-wider">AI Провайдер</th>
                                <th className="px-6 py-4 font-medium text-neu-muted text-xs uppercase tracking-wider">Статус</th>
                                <th className="px-6 py-4 font-medium text-neu-muted text-xs uppercase tracking-wider w-20">Действия</th>
                            </tr>
                        </thead>
                        <tbody>
                            {instances.map(inst => (
                                <tr key={inst.id}
                                    className="hover:bg-neu-surface-2/50 transition-colors"
                                    style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                                    <td className="px-6 py-4 text-neu-muted text-sm">#{inst.id}</td>
                                    <td className="px-6 py-4">
                                        <span className="font-medium text-neu-text">{inst.name}</span>
                                    </td>
                                    <td className="px-6 py-4">
                                        <span className="text-sm text-neu-muted">
                                            AITunnel
                                        </span>
                                    </td>
                                    <td className="px-6 py-4">
                                        {inst.isActive !== 0 ? (
                                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full shadow-neu-raised-sm"
                                                style={{ color: '#22c55e', background: 'rgba(34,197,94,0.08)' }}>
                                                <Power size={12} /> Активен
                                            </span>
                                        ) : (
                                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full shadow-neu-raised-sm"
                                                style={{ color: '#a0a0a8', background: 'rgba(160,160,168,0.08)' }}>
                                                <PowerOff size={12} /> Неактивен
                                            </span>
                                        )}
                                    </td>
                                    <td className="px-6 py-4">
                                        <button
                                            onClick={() => handleDelete(inst.id, inst.name)}
                                            disabled={deleting === inst.id}
                                            className="text-neu-muted hover:text-red-400 transition-all p-2 rounded-xl hover:bg-red-500/10 hover:shadow-neu-raised-sm"
                                            title="Удалить бизнес"
                                        >
                                            {deleting === inst.id ? (
                                                <div className="w-4 h-4 border-2 border-red-400 border-t-transparent rounded-full animate-spin" />
                                            ) : (
                                                <Trash2 size={16} />
                                            )}
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
