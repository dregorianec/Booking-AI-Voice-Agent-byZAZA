import React, { createContext, useContext, useState, useEffect } from 'react';
import { getInstances } from '../api';

interface Instance {
    id: number;
    name: string;
    [key: string]: any;
    greenApiInstance?: string;
    greenApiToken?: string;
    aiProvider?: string;
    yandexGptKey?: string;
    yandexGptFolderId?: string;
    yandexGptModelUri?: string;
    aiTemperature?: string;
    aiResponseFormat?: string;
    systemPrompt?: string;
    yclientsLink?: string;
    yclientsCompanyId?: string;
    yclientsFormId?: string;
    crmIntegration?: string;
    amoCrmAccessToken?: string;
    amoCrmDomain?: string;
    bitrix24WebhookUrl?: string;
    isActive?: number;
}

interface InstanceContextType {
    instances: Instance[];
    currentInstanceId: number | null;
    setInstanceId: (id: number) => void;
    refreshInstances: () => void;
}

const InstanceContext = createContext<InstanceContextType | undefined>(undefined);

export function InstanceProvider({ children }: { children: React.ReactNode }) {
    const [instances, setInstances] = useState<Instance[]>([]);
    const [currentInstanceId, setCurrentInstanceId] = useState<number | null>(null);

    const refreshInstances = async () => {
        try {
            const data = await getInstances();
            if (data.success) {
                setInstances(data.instances);
                if (!currentInstanceId && data.instances.length > 0) {
                    setCurrentInstanceId(data.instances[0].id);
                }
            }
        } catch (e) {
            console.error(e);
        }
    };

    useEffect(() => {
        refreshInstances();
    }, []);

    return (
        <InstanceContext.Provider value={{ instances, currentInstanceId, setInstanceId: setCurrentInstanceId, refreshInstances }}>
            {children}
        </InstanceContext.Provider>
    );
}

export function useInstance() {
    const context = useContext(InstanceContext);
    if (!context) throw new Error('useInstance must be used within InstanceProvider');
    return context;
}
