import axios from 'axios';

const api = axios.create({
    baseURL: '/api',
});

export const getInstances = () => api.get('/instances').then(res => res.data);
export const createInstance = (data: any) => api.post('/instances', data).then(res => res.data);
export const updateInstance = (id: number, data: any) => api.put(`/instances/${id}`, data).then(res => res.data);
export const deleteInstance = (id: number) => api.delete(`/instances/${id}`).then(res => res.data);
export const simulateChat = (data: any) => api.post('/simulate', data).then(res => res.data);
export const getClients = (instanceId: number) => api.get(`/clients/${instanceId}`).then(res => res.data);
export const deleteLead = (instanceId: number, chatId: string) => api.delete(`/clients/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);
export const updateClientStatus = (instanceId: number, chatId: string, status: string) => api.put(`/clients/${instanceId}/${encodeURIComponent(chatId)}/status`, { status }).then(res => res.data);
export const getStatusHistory = (instanceId: number, chatId: string) => api.get(`/clients/${instanceId}/${encodeURIComponent(chatId)}/status-history`).then(res => res.data);
export const getMessages = (instanceId: number, chatId: string) => api.get(`/messages/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);
export const getStats = (instanceId: number) => api.get(`/stats/${instanceId}`).then(res => res.data);

// --- GREEN-API Management ---
export const getGreenApiStatus = (instanceId: number, force = false) =>
    api.get(`/green-api/status/${instanceId}${force ? '?force=1' : ''}`).then(res => res.data);
export const getGreenApiQR = (instanceId: number) => api.get(`/green-api/qr/${instanceId}`).then(res => res.data);
export const setupGreenApiWebhook = (instanceId: number, webhookUrl?: string) =>
    api.post(`/green-api/setup-webhook/${instanceId}`, webhookUrl ? { webhookUrl } : {}).then(res => res.data);
export const greenApiLogout = (instanceId: number) => api.post(`/green-api/logout/${instanceId}`).then(res => res.data);
export const greenApiReboot = (instanceId: number) => api.post(`/green-api/reboot/${instanceId}`).then(res => res.data);

// --- Templates ---
export const getTemplates = (instanceId: number) => api.get(`/templates/${instanceId}`).then(res => res.data);
export const createTemplate = (instanceId: number, data: { label: string; text: string }) => api.post(`/templates/${instanceId}`, data).then(res => res.data);
export const deleteTemplate = (instanceId: number, templateId: number) => api.delete(`/templates/${instanceId}/${templateId}`).then(res => res.data);

// --- Send Message (Quick Reply) ---
export const sendMessageToClient = (instanceId: number, chatId: string, text: string) =>
    api.post(`/clients/${instanceId}/${encodeURIComponent(chatId)}/send-message`, { text }).then(res => res.data);

// --- Tags ---
export const updateClientTags = (instanceId: number, chatId: string, tags: string[]) =>
    api.put(`/clients/${instanceId}/${encodeURIComponent(chatId)}/tags`, { tags }).then(res => res.data);

// --- Push Notifications ---
export const getVapidPublicKey = () => api.get('/push/vapid-public-key').then(res => res.data);
export const subscribePush = (subscription: PushSubscriptionJSON, instanceId?: number) =>
    api.post('/push/subscribe', { subscription, instanceId }).then(res => res.data);
export const unsubscribePush = (endpoint: string) =>
    api.post('/push/unsubscribe', { endpoint }).then(res => res.data);
export const testPushNotification = (instanceId?: number) =>
    api.post('/push/test', { instanceId }).then(res => res.data);

// --- Analytics ---
export const getAnalyticsFunnel = (instanceId: number) =>
    api.get(`/analytics/funnel/${instanceId}`).then(res => res.data);
export const getAnalyticsAvgTime = (instanceId: number) =>
    api.get(`/analytics/avg-time/${instanceId}`).then(res => res.data);
export const getAnalyticsExportUrl = (instanceId: number, format: string, dateFrom?: string, dateTo?: string) => {
    const params = new URLSearchParams({ format });
    if (dateFrom) params.set('from', dateFrom);
    if (dateTo) params.set('to', dateTo);
    return `/api/analytics/export/${instanceId}?${params.toString()}`;
};
export const getAnalyticsHeatmap = (instanceId: number) =>
    api.get(`/analytics/activity-heatmap/${instanceId}`).then(res => res.data);
export const getAnalyticsMessagesOverTime = (instanceId: number, days = 30) =>
    api.get(`/analytics/messages-over-time/${instanceId}?days=${days}`).then(res => res.data);
export const getAnalyticsChannelBreakdown = (instanceId: number) =>
    api.get(`/analytics/channel-breakdown/${instanceId}`).then(res => res.data);
export const getAnalyticsResponseTimes = (instanceId: number) =>
    api.get(`/analytics/response-times/${instanceId}`).then(res => res.data);
export const getAnalyticsSmartSummary = (instanceId: number) =>
    api.get(`/analytics/smart-summary/${instanceId}`).then(res => res.data);
export const getAnalyticsLeadsOverTime = (instanceId: number, days = 30) =>
    api.get(`/analytics/leads-over-time/${instanceId}?days=${days}`).then(res => res.data);

// --- AI Features ---
export const getAiModels = (instanceId: number) =>
    api.get(`/ai/models/${instanceId}`).then(res => res.data);
export const getAiSummary = (instanceId: number, chatId: string) =>
    api.post(`/ai/summary/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);
export const getAiNextStep = (instanceId: number, chatId: string) =>
    api.post(`/ai/next-step/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);

// --- Personalization ---
export const getClientProfile = (instanceId: number, chatId: string) =>
    api.get(`/personalization/profile/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);
export const buildClientProfile = (instanceId: number, chatId: string) =>
    api.post(`/personalization/profile/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);
export const getOptimalContactTime = (instanceId: number, chatId: string) =>
    api.get(`/personalization/contact-time/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);
export const generateOffer = (instanceId: number, chatId: string) =>
    api.post(`/personalization/offer/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);
export const getDynamicPricing = (instanceId: number, chatId: string) =>
    api.get(`/personalization/pricing/${instanceId}/${encodeURIComponent(chatId)}`).then(res => res.data);

// --- Smart Triggers ---
export const getTriggers = (instanceId: number) =>
    api.get(`/triggers/${instanceId}`).then(res => res.data);
export const createTrigger = (instanceId: number, data: any) =>
    api.post(`/triggers/${instanceId}`, data).then(res => res.data);
export const updateTrigger = (instanceId: number, triggerId: number, data: any) =>
    api.put(`/triggers/${instanceId}/${triggerId}`, data).then(res => res.data);
export const deleteTrigger = (instanceId: number, triggerId: number) =>
    api.delete(`/triggers/${instanceId}/${triggerId}`).then(res => res.data);
export const getTriggerLog = (instanceId: number) =>
    api.get(`/triggers/${instanceId}/log`).then(res => res.data);

// --- Sequences ---
export const getSequences = (instanceId: number) =>
    api.get(`/sequences/${instanceId}`).then(res => res.data);
export const createSequence = (instanceId: number, data: any) =>
    api.post(`/sequences/${instanceId}`, data).then(res => res.data);
export const updateSequence = (instanceId: number, seqId: number, data: any) =>
    api.put(`/sequences/${instanceId}/${seqId}`, data).then(res => res.data);
export const deleteSequence = (instanceId: number, seqId: number) =>
    api.delete(`/sequences/${instanceId}/${seqId}`).then(res => res.data);
export const getSequenceSteps = (instanceId: number, seqId: number) =>
    api.get(`/sequences/${instanceId}/${seqId}/steps`).then(res => res.data);
export const addSequenceStep = (instanceId: number, seqId: number, data: any) =>
    api.post(`/sequences/${instanceId}/${seqId}/steps`, data).then(res => res.data);
export const updateSequenceStep = (instanceId: number, seqId: number, stepId: number, data: any) =>
    api.put(`/sequences/${instanceId}/${seqId}/steps/${stepId}`, data).then(res => res.data);
export const deleteSequenceStep = (instanceId: number, seqId: number, stepId: number) =>
    api.delete(`/sequences/${instanceId}/${seqId}/steps/${stepId}`).then(res => res.data);
export const assignToSequence = (instanceId: number, seqId: number, chatId: string) =>
    api.post(`/sequences/${instanceId}/${seqId}/assign/${encodeURIComponent(chatId)}`).then(res => res.data);
export const bulkAssignSequence = (instanceId: number, seqId: number, chatIds: string[]) =>
    api.post(`/sequences/${instanceId}/${seqId}/bulk-assign`, { chatIds }).then(res => res.data);

// --- Channels ---
export const getChannelStatus = (instanceId: number) =>
    api.get(`/channels/${instanceId}/status`).then(res => res.data);
export const testTelegram = (instanceId: number) =>
    api.post(`/channels/${instanceId}/telegram/test`).then(res => res.data);
export const testEmail = (instanceId: number) =>
    api.post(`/channels/${instanceId}/email/test`).then(res => res.data);
export const testVk = (instanceId: number) =>
    api.post(`/channels/${instanceId}/vk/test`).then(res => res.data);
export const testMax = (instanceId: number) =>
    api.post(`/channels/${instanceId}/max/test`).then(res => res.data);

// --- Language ---
export const detectLanguage = (text: string) =>
    api.post('/language/detect', { text }).then(res => res.data);
export const translateText = (text: string, from: string, to: string, instanceId?: number) =>
    api.post('/language/translate', { text, from, to, instanceId }).then(res => res.data);

// --- Knowledge Base (RAG) ---
export const getKnowledgeBaseFiles = (instanceId: number) =>
    api.get(`/knowledge-base/${instanceId}`).then(res => res.data);

export const uploadKnowledgeBaseFiles = (instanceId: number, files: File[]) => {
    const formData = new FormData();
    files.forEach(f => formData.append('files', f));
    return api.post(`/knowledge-base/${instanceId}/upload`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
    }).then(res => res.data);
};

export const uploadKnowledgeBaseFile = (instanceId: number, file: File) =>
    uploadKnowledgeBaseFiles(instanceId, [file]);

export const getUploadStatus = (instanceId: number, jobId: string) =>
    api.get(`/knowledge-base/${instanceId}/upload-status/${jobId}`).then(res => res.data);

export const deleteKnowledgeBaseFile = (instanceId: number, fileId: number) =>
    api.delete(`/knowledge-base/${instanceId}/${fileId}`).then(res => res.data);

export const searchKnowledgeBase = (instanceId: number, query: string, searchType: string = 'hybrid', k: number = 5) =>
    api.post(`/knowledge-base/${instanceId}/search`, { query, searchType, k }).then(res => res.data);

export const getKnowledgeBaseStats = (instanceId: number) =>
    api.get(`/knowledge-base/${instanceId}/stats`).then(res => res.data);

export const rebuildKnowledgeBaseEmbeddings = (instanceId: number) =>
    api.post(`/knowledge-base/${instanceId}/rebuild-embeddings`).then(res => res.data);

export const getDocumentChunks = (instanceId: number, kbId: number) =>
    api.get(`/knowledge-base/${instanceId}/document/${kbId}/chunks`).then(res => res.data);

export const deleteChunk = (instanceId: number, chunkId: number) =>
    api.delete(`/knowledge-base/${instanceId}/chunks/${chunkId}`).then(res => res.data);

export const updateChunk = (instanceId: number, chunkId: number, text: string, section?: string) =>
    api.put(`/knowledge-base/${instanceId}/chunks/${chunkId}`, { text, section }).then(res => res.data);

export const getRAGAnalytics = (instanceId: number) =>
    api.get(`/knowledge-base/${instanceId}/analytics`).then(res => res.data);

export const migrateEmbeddings = (instanceId: number, dimensions: number) =>
    api.post(`/knowledge-base/${instanceId}/migrate-embeddings`, { dimensions }).then(res => res.data);

export const getDocumentVersions = (instanceId: number, originalName: string) =>
    api.get(`/knowledge-base/${instanceId}/versions/${encodeURIComponent(originalName)}`).then(res => res.data);

// --- Payments (YooKassa) ---
export const getPayments = (instanceId: number) =>
    api.get(`/payments/${instanceId}`).then(res => res.data);
export const createPayment = (instanceId: number, chatId: string, amount: number, description?: string) =>
    api.post(`/payments/${instanceId}/create`, { chatId, amount, description }).then(res => res.data);

// --- Revenue Forecast ---
export const getRevenueForecast = (instanceId: number) =>
    api.get(`/analytics/forecast/${instanceId}`).then(res => res.data);

export default api;
