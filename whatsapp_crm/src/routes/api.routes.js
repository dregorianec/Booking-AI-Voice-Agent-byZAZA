const express = require('express');
const router = express.Router();
const axios = require('axios');
const DB = require('../services/database.service');
const AIService = require('../services/ai.service');
const WhatsAppService = require('../services/whatsapp.service');
const GreenApiService = require('../services/green-api.service');
const PushService = require('../services/push.service');
const Logger = require('../utils/logger');
const { VALID_STATUSES } = require('../utils/constants');
const config = require('../config');

// --- Health Check ---

router.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
    });
});

// --- Instances (Businesses) ---

router.get('/instances', async (req, res) => {
    try {
        const instances = await DB.getInstances();
        res.json({ success: true, instances });
    } catch (e) {
        Logger.error('GET /instances error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/instances', async (req, res) => {
    try {
        if (!req.body.name || !req.body.name.trim()) {
            return res.status(400).json({ success: false, error: 'name is required' });
        }
        const instance = await DB.createInstance(req.body);
        res.json({ success: true, instance });
    } catch (e) {
        Logger.error('POST /instances error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.put('/instances/:id', async (req, res) => {
    try {
        const instance = await DB.updateInstance(req.params.id, req.body);
        res.json({ success: true, instance });
    } catch (e) {
        Logger.error('PUT /instances/:id error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.delete('/instances/:id', async (req, res) => {
    try {
        await DB.deleteInstance(req.params.id);
        res.json({ success: true });
    } catch (e) {
        Logger.error('DELETE /instances/:id error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// --- Clients ---

router.get('/clients/:instanceId', async (req, res) => {
    try {
        const clients = await DB.getClients(req.params.instanceId);
        res.json({ success: true, clients });
    } catch (e) {
        Logger.error('GET /clients/:instanceId error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.put('/clients/:instanceId/:chatId/status', async (req, res) => {
    try {
        const { status, reason } = req.body;
        if (!status || !VALID_STATUSES.includes(status)) {
            return res.status(400).json({ success: false, error: `Invalid status. Valid: ${VALID_STATUSES.join(', ')}` });
        }
        await DB.updateClientStatus(req.params.instanceId, req.params.chatId, status, reason || 'Manual (Admin Panel)', 'manual');
        res.json({ success: true });
    } catch (e) {
        Logger.error('PUT /clients/:instanceId/:chatId/status error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.get('/clients/:instanceId/:chatId/status-history', async (req, res) => {
    try {
        const history = await DB.getStatusHistory(req.params.instanceId, req.params.chatId);
        res.json({ success: true, history });
    } catch (e) {
        Logger.error('GET /clients/:instanceId/:chatId/status-history error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.delete('/clients/:instanceId/:chatId', async (req, res) => {
    try {
        await DB.deleteLead(req.params.instanceId, req.params.chatId);
        res.json({ success: true });
    } catch (e) {
        Logger.error('DELETE /clients/:instanceId/:chatId error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// --- Messages for a client ---

router.get('/messages/:instanceId/:chatId', async (req, res) => {
    try {
        const messages = await DB.getMessages(req.params.instanceId, req.params.chatId);
        res.json({ success: true, messages });
    } catch (e) {
        Logger.error('GET /messages error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// --- Stats ---

router.get('/stats/:instanceId', async (req, res) => {
    try {
        const stats = await DB.getStats(req.params.instanceId);
        res.json({ success: true, stats });
    } catch (e) {
        Logger.error('GET /stats/:instanceId error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// Simulator state: track leadStatus across messages in-memory with limit
const simulatorState = new Map(); // instanceId -> leadStatus
const MAX_SIMULATOR_STATE_SIZE = 1000;

router.post('/simulate', async (req, res) => {
    try {
        const { message, history, instanceId } = req.body;

        // Retrieve or initialize simulator lead status for this instance
        const simKey = instanceId || 'default';
        let currentLeadStatus = simulatorState.get(simKey) || 'new';

        // Reset if history is empty (new conversation)
        if (!history || history.length === 0) {
            currentLeadStatus = 'new';
        }

        let context = {
            clientName: 'Тестовый Клиент',
            leadStatus: currentLeadStatus,
            systemPrompt: 'Ты полезный ассистент.',
            instanceConfig: {}
        };

        if (instanceId) {
            const instance = await DB.getInstance(instanceId);
            if (instance) {
                context = {
                    clientName: 'Тестовый Клиент',
                    leadStatus: currentLeadStatus,
                    systemPrompt: instance.systemPrompt || 'Ты полезный ассистент.',
                    yclientsLink: instance.yclientsLink,
                    salesGoal: instance.salesGoal || 'call',
                    instanceId,
                    instanceConfig: {
                        aiProvider: instance.aiProvider,
                        yandexGptKey: instance.yandexGptKey,
                        yandexGptFolderId: instance.yandexGptFolderId,
                        yandexGptModelUri: instance.yandexGptModelUri,
                        aiTemperature: instance.aiTemperature,
                        aiResponseFormat: instance.aiResponseFormat,
                    }
                };

                try {
                    const RAGService = require('../services/rag.service');
                    const rag = await RAGService.buildConversationContext(instanceId, null, message, {
                        k: 5,
                        history: history || []
                    });
                    context.ragContext = rag.context;
                    context.ragSearched = rag.searched;
                    if (context.ragContext) {
                        Logger.info(`[RAG] Found simulator context (query: "${rag.query.substring(0, 50)}...")`);
                    }
                } catch (ragError) {
                    Logger.warn('[Simulator] RAG search failed:', ragError.message);
                    context.ragContext = '';
                }
            }
        }

        const response = await AIService.getResponse(history || [], context);

        // Track lead status changes from AI response in simulator
        if (response && typeof response === 'object' && response.status && VALID_STATUSES.includes(response.status)) {
            if (simulatorState.size >= MAX_SIMULATOR_STATE_SIZE) {
                // simple LRU: remove first key
                const firstKey = simulatorState.keys().next().value;
                simulatorState.delete(firstKey);
            }
            simulatorState.set(simKey, response.status);
        }

        res.json({ success: true, response });
    } catch (e) {
        Logger.error('POST /simulate error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// --- Webhook ---

// GET endpoint for webhook connectivity test
router.get('/webhook', (req, res) => {
    Logger.info('[WEBHOOK-TEST] GET /api/webhook called — webhook URL is reachable!');
    res.json({ success: true, message: 'Webhook endpoint is reachable', timestamp: new Date().toISOString() });
});

router.post('/webhook', async (req, res) => {
    try {
        const body = req.body;

        // ======= BASIC LOGGING =======
        Logger.debug(`[WEBHOOK] ← Incoming webhook request. Type: ${body.typeWebhook || 'unknown'}`);
        if (body.instanceData) {
            Logger.debug(`[WEBHOOK] idInstance: ${body.instanceData.idInstance}`);
        }
        if (body.senderData) {
            Logger.debug(`[WEBHOOK] Sender: ${body.senderData.senderName} (${body.senderData.chatId})`);
        }
        // =================================

        // Try to find instance by greenApiInstance
        if (body.instanceData) {
            const idInstance = body.instanceData.idInstance?.toString();
            Logger.info(`[WEBHOOK] Looking up instance by greenApiInstance: "${idInstance}"`);
            const instance = await DB.getInstanceByGreenApi(idInstance);
            if (instance) {
                Logger.info(`[WEBHOOK] ✅ Found instance: id=${instance.id}, name=${instance.name}`);
                await WhatsAppService.processWebhook(body, instance.id);
            } else {
                // Show all instances for debugging
                const allInstances = await DB.getInstances();
                const instanceList = allInstances.map(i => `id=${i.id} greenApi="${i.greenApiInstance}"`).join(', ');
                Logger.warn(`[WEBHOOK] ❌ No instance found for idInstance="${idInstance}". Known instances: [${instanceList}]`);
            }
        } else {
            Logger.warn(`[WEBHOOK] ⚠️ No instanceData in webhook body. Full body: ${JSON.stringify(body).substring(0, 500)}`);
        }

        res.json({ success: true });
    } catch (e) {
        Logger.error('[WEBHOOK] Error processing webhook:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// GREEN-API Management Routes
// =============================================

/**
 * Server-side status cache to avoid GREEN-API rate limits (429).
 * Key: instanceId, Value: { data, timestamp }
 * TTL: 30 seconds — cached result is returned if fresh enough.
 * Use ?force=1 query param to bypass cache.
 */
const statusCache = new Map();
const STATUS_CACHE_TTL = 30 * 1000; // 30 seconds

/**
 * Helper: Get & validate GREEN-API credentials from DB for a given instanceId
 */
async function getGreenApiCreds(instanceId) {
    const instance = await DB.getInstance(instanceId);
    if (!instance) {
        return { error: 'Instance not found', status: 404 };
    }
    if (!instance.greenApiInstance || !instance.greenApiToken) {
        return { error: 'GREEN-API credentials not configured. Enter ID Instance and API Token first.', status: 400 };
    }
    return { instance };
}

async function getLocalPublicTunnelUrl() {
    try {
        const response = await axios.get('http://127.0.0.1:4040/api/tunnels', { timeout: 1000 });
        const tunnels = response.data?.tunnels || [];
        const httpsTunnel = tunnels.find(t => t.proto === 'https' && t.public_url);
        return httpsTunnel?.public_url || null;
    } catch (e) {
        return null;
    }
}

/**
 * GET /api/green-api/status/:instanceId?force=1
 * Returns GREEN-API instance state + WhatsApp account info.
 * Uses server-side cache (30s) to avoid rate limiting.
 */
router.get('/green-api/status/:instanceId', async (req, res) => {
    try {
        const instanceId = req.params.instanceId;
        const forceRefresh = req.query.force === '1';

        // Check cache first
        const cached = statusCache.get(instanceId);
        if (!forceRefresh && cached && (Date.now() - cached.timestamp) < STATUS_CACHE_TTL) {
            return res.json({ ...cached.data, cached: true });
        }

        const creds = await getGreenApiCreds(instanceId);
        if (creds.error) return res.status(creds.status).json({ success: false, error: creds.error });

        const { instance } = creds;
        const stateResult = await GreenApiService.getStateInstance(
            instance.greenApiInstance, instance.greenApiToken, instance.greenApiUrl
        );

        let waSettings = null;
        if (stateResult.success && stateResult.data?.stateInstance === 'authorized') {
            const waResult = await GreenApiService.getWaSettings(
                instance.greenApiInstance, instance.greenApiToken, instance.greenApiUrl
            );
            if (waResult.success) waSettings = waResult.data;
        }

        const responseData = {
            success: stateResult.success,
            state: stateResult.data,
            waSettings,
            error: stateResult.error
        };

        // Store in cache only if we got a valid response
        if (stateResult.success) {
            statusCache.set(instanceId, { data: responseData, timestamp: Date.now() });
        }

        res.json(responseData);
    } catch (e) {
        Logger.error('GET /green-api/status error:', e);
        // On error, try returning stale cache if available
        const cached = statusCache.get(req.params.instanceId);
        if (cached) {
            return res.json({ ...cached.data, cached: true, stale: true });
        }
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/green-api/qr/:instanceId
 * Returns QR code (base64) for WhatsApp authorization
 */
router.get('/green-api/qr/:instanceId', async (req, res) => {
    try {
        const creds = await getGreenApiCreds(req.params.instanceId);
        if (creds.error) return res.status(creds.status).json({ success: false, error: creds.error });

        const { instance } = creds;
        const result = await GreenApiService.getQR(
            instance.greenApiInstance, instance.greenApiToken, instance.greenApiUrl
        );

        res.json({
            success: result.success,
            ...result.data,
            error: result.error
        });
    } catch (e) {
        Logger.error('GET /green-api/qr error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * POST /api/green-api/setup-webhook/:instanceId
 * Auto-configures GREEN-API to send webhooks to this server
 */
router.post('/green-api/setup-webhook/:instanceId', async (req, res) => {
    try {
        const creds = await getGreenApiCreds(req.params.instanceId);
        if (creds.error) return res.status(creds.status).json({ success: false, error: creds.error });

        const { instance } = creds;

        // Determine webhook URL from request body or auto-detect.
        // If the admin is opened on localhost, GREEN-API needs a public tunnel URL.
        const host = req.get('host');
        const isLocalHost = host.includes('localhost') || host.includes('127.0.0.1');
        const tunnelUrl = isLocalHost ? await getLocalPublicTunnelUrl() : null;
        const resolvedProtocol = isLocalHost ? 'http' : req.protocol;
        const publicBaseUrl = tunnelUrl || `${resolvedProtocol}://${host}`;
        const webhookUrl = req.body.webhookUrl || `${publicBaseUrl}/api/webhook`;

        const settings = {
            webhookUrl: webhookUrl,
            webhookUrlToken: '',
            incomingWebhook: 'yes',
            outgoingWebhook: 'no',
            outgoingMessageWebhook: 'no',
            outgoingAPIMessageWebhook: 'no',
            stateWebhook: 'yes',
            deviceWebhook: 'no',
            keepOnlineStatus: 'yes',
            pollMessageWebhook: 'no',
            incomingBlockWebhook: 'no',
            incomingCallWebhook: 'no',
            editedMessageWebhook: 'no',
            deletedMessageWebhook: 'no',
            markIncomingMessagesReaded: 'yes',
            markIncomingMessagesReadedOnReply: 'yes',
            delaySendMessagesMilliseconds: 3000,
        };

        const result = await GreenApiService.setSettings(
            instance.greenApiInstance, instance.greenApiToken, instance.greenApiUrl, settings
        );

        res.json({
            success: result.success,
            webhookUrl,
            data: result.data,
            error: result.error
        });
    } catch (e) {
        Logger.error('POST /green-api/setup-webhook error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * POST /api/green-api/logout/:instanceId
 * Disconnects WhatsApp account from GREEN-API instance
 */
router.post('/green-api/logout/:instanceId', async (req, res) => {
    try {
        const creds = await getGreenApiCreds(req.params.instanceId);
        if (creds.error) return res.status(creds.status).json({ success: false, error: creds.error });

        const { instance } = creds;
        const result = await GreenApiService.logout(
            instance.greenApiInstance, instance.greenApiToken, instance.greenApiUrl
        );

        res.json({
            success: result.success,
            data: result.data,
            error: result.error
        });
    } catch (e) {
        Logger.error('POST /green-api/logout error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * POST /api/green-api/reboot/:instanceId
 * Reboots GREEN-API instance
 */
router.post('/green-api/reboot/:instanceId', async (req, res) => {
    try {
        const creds = await getGreenApiCreds(req.params.instanceId);
        if (creds.error) return res.status(creds.status).json({ success: false, error: creds.error });

        const { instance } = creds;
        const result = await GreenApiService.reboot(
            instance.greenApiInstance, instance.greenApiToken, instance.greenApiUrl
        );

        res.json({
            success: result.success,
            data: result.data,
            error: result.error
        });
    } catch (e) {
        Logger.error('POST /green-api/reboot error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// AI Features Routes (Feature 5 & 6)
// =============================================

router.get('/ai/models/:instanceId', async (req, res) => {
    try {
        const instance = await DB.getInstance(req.params.instanceId);
        if (!instance) {
            return res.status(404).json({ success: false, error: 'Instance not found' });
        }

        const apiKey = instance.yandexGptKey || config.aiTunnel.apiKey;
        if (!apiKey) {
            return res.status(400).json({ success: false, error: 'AITunnel API key is not configured' });
        }

        const baseUrl = (config.aiTunnel.apiUrl || 'https://api.aitunnel.ru/v1').replace(/\/+$/, '');
        const response = await axios.get(`${baseUrl}/models`, {
            headers: { Authorization: `Bearer ${apiKey}` },
            timeout: 15000
        });

        const payload = response.data?.data || response.data?.models || response.data;
        const rawModels = Array.isArray(payload) ? payload : Object.values(payload || {});
        const models = rawModels
            .map((model) => {
                if (typeof model === 'string') return { id: model, name: model };
                const id = model?.id || model?.name || model?.model;
                return id ? { id, name: model.name || id } : null;
            })
            .filter(Boolean)
            .sort((a, b) => a.id.localeCompare(b.id));

        res.json({ success: true, models });
    } catch (e) {
        Logger.warn('GET /ai/models error:', e.response?.data || e.message);
        res.status(502).json({
            success: false,
            error: e.response?.data?.error?.message || e.message
        });
    }
});

/**
 * POST /api/ai/summary/:instanceId/:chatId
 * Returns a 3-line AI-generated summary of the conversation.
 */
router.post('/ai/summary/:instanceId/:chatId', async (req, res) => {
    try {
        const { instanceId, chatId } = req.params;
        const messages = await DB.getMessages(instanceId, decodeURIComponent(chatId));
        const instance = await DB.getInstance(instanceId);
        if (!instance) return res.status(404).json({ success: false, error: 'Instance not found' });

        const summary = await AIService.getSummary(messages, instance);
        res.json({ success: true, summary });
    } catch (e) {
        Logger.error('POST /ai/summary error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * POST /api/ai/next-step/:instanceId/:chatId
 * Returns a specific recommended action for the manager.
 */
router.post('/ai/next-step/:instanceId/:chatId', async (req, res) => {
    try {
        const { instanceId, chatId } = req.params;
        const messages = await DB.getMessages(instanceId, decodeURIComponent(chatId));
        const instance = await DB.getInstance(instanceId);
        if (!instance) return res.status(404).json({ success: false, error: 'Instance not found' });

        const client = await DB.getClient(instanceId, decodeURIComponent(chatId));
        const currentStatus = client ? client.leadStatus : 'new';

        const nextStep = await AIService.getNextStep(messages, currentStatus, instance);
        res.json({ success: true, nextStep });
    } catch (e) {
        Logger.error('POST /ai/next-step error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// ANALYTICS Routes
// =============================================

/**
 * GET /api/analytics/funnel/:instanceId
 * Returns transition counts between statuses from lead_status_history.
 * Suitable for building a Sankey/funnel diagram.
 */
router.get('/analytics/funnel/:instanceId', async (req, res) => {
    try {
        const { instanceId } = req.params;
        const transitions = await DB.getFunnelTransitions(instanceId);

        // Current pipeline counts for node sizing
        const pipeline = {};
        const statusRows = DB.all(
            "SELECT leadStatus, COUNT(*) as count FROM clients WHERE instanceId = ? GROUP BY leadStatus",
            [instanceId]
        );
        statusRows.forEach(r => { pipeline[r.leadStatus] = r.count; });

        // Calculate drop-offs between main funnel stages
        const FUNNEL_STAGES = ['new', 'qualified', 'audit', 'offer', 'booked'];
        const holes = FUNNEL_STAGES.slice(0, -1).map(from => {
            const to = FUNNEL_STAGES[FUNNEL_STAGES.indexOf(from) + 1];
            const advanced = transitions.find(t => t.fromStatus === from && t.toStatus === to);
            const advancedCount = advanced ? advanced.count : 0;
            const totalFromStatus = transitions.filter(t => t.fromStatus === from).reduce((s, t) => s + t.count, 0);
            const dropRate = totalFromStatus > 0 ? Math.round(((totalFromStatus - advancedCount) / totalFromStatus) * 100) : 0;
            return { from, to, advancedCount, totalFromStatus, dropRate };
        });

        const bottleneck = holes.reduce((worst, h) => h.dropRate > (worst?.dropRate || 0) ? h : worst, null);

        res.json({ success: true, transitions, pipeline, holes, bottleneck });
    } catch (e) {
        Logger.error('GET /analytics/funnel error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/analytics/avg-time/:instanceId
 * Returns average time leads spend in each status (bottleneck detection).
 */
router.get('/analytics/avg-time/:instanceId', async (req, res) => {
    try {
        const data = await DB.getAvgTimePerStatus(req.params.instanceId);
        const stages = data.filter(d => !['junk', 'booked'].includes(d.status) && d.sampleCount > 0);
        const bottleneck = stages.reduce((worst, s) => s.avgHours > (worst?.avgHours || 0) ? s : worst, null);
        res.json({ success: true, data, bottleneck });
    } catch (e) {
        Logger.error('GET /analytics/avg-time error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/analytics/export/:instanceId?format=csv|xlsx&from=YYYY-MM-DD&to=YYYY-MM-DD
 * Exports all leads with status history as CSV or Excel file.
 */
router.get('/analytics/export/:instanceId', async (req, res) => {
    try {
        const { instanceId } = req.params;
        const { format = 'csv', from: dateFrom = null, to: dateTo = null } = req.query;

        const leads = await DB.getLeadsForExport(instanceId, dateFrom, dateTo);

        if (format === 'xlsx') {
            const XLSX = require('xlsx');

            const leadsData = leads.map(l => ({
                'ID': l.id,
                'Имя': l.senderName,
                'Телефон/ChatId': l.chatId,
                'Статус': l.leadStatus,
                'Последнее сообщение': l.lastMessage || '',
                'Дата создания': l.createdAt,
                'Дата обновления': l.updatedAt,
            }));

            const historyData = [];
            for (const l of leads) {
                for (const h of (l.statusHistory || [])) {
                    historyData.push({
                        'Имя клиента': l.senderName,
                        'ChatId': l.chatId,
                        'Из статуса': h.fromStatus || '—',
                        'В статус': h.toStatus,
                        'Причина': h.reason || '',
                        'Кто изменил': h.changedBy,
                        'Дата': h.createdAt,
                    });
                }
            }

            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(leadsData.length ? leadsData : [{ 'Нет данных': '' }]), 'Лиды');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(historyData.length ? historyData : [{ 'Нет данных': '' }]), 'История статусов');

            const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
            const dateStr = new Date().toISOString().split('T')[0];
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="leads_${instanceId}_${dateStr}.xlsx"`);
            return res.send(buf);

        } else {
            // CSV with BOM for Excel UTF-8
            const esc = v => `"${String(v || '').replace(/"/g, '""')}"`;
            const lines = [
                ['ID', 'Имя', 'Телефон/ChatId', 'Статус', 'Последнее сообщение', 'Дата создания', 'Дата обновления', 'История статусов'].join(',')
            ];
            for (const l of leads) {
                const historyStr = (l.statusHistory || []).map(h => `${h.fromStatus || '—'}→${h.toStatus}`).join(' | ');
                lines.push([l.id, esc(l.senderName), esc(l.chatId), esc(l.leadStatus), esc(l.lastMessage), esc(l.createdAt), esc(l.updatedAt), esc(historyStr)].join(','));
            }
            const dateStr = new Date().toISOString().split('T')[0];
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="leads_${instanceId}_${dateStr}.csv"`);
            return res.send('\uFEFF' + lines.join('\n'));
        }
    } catch (e) {
        Logger.error('GET /analytics/export error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/analytics/activity-heatmap/:instanceId
 * Returns message counts grouped by day-of-week and hour for heatmap visualization
 */
router.get('/analytics/activity-heatmap/:instanceId', async (req, res) => {
    try {
        const { instanceId } = req.params;
        const rows = DB.all(`
            SELECT 
                CAST(strftime('%w', timestamp) AS INTEGER) as dayOfWeek,
                CAST(strftime('%H', timestamp) AS INTEGER) as hour,
                COUNT(*) as count
            FROM messages
            WHERE instanceId = ?
            GROUP BY dayOfWeek, hour
        `, [instanceId]);
        res.json({ success: true, heatmap: rows });
    } catch (e) {
        Logger.error('GET /analytics/activity-heatmap error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/analytics/messages-over-time/:instanceId?days=30
 * Returns daily message counts for the last N days
 */
router.get('/analytics/messages-over-time/:instanceId', async (req, res) => {
    try {
        const { instanceId } = req.params;
        const days = Math.min(Math.max(parseInt(req.query.days) || 30, 1), 365);
        const daysParam = '-' + days + ' days';
        const rows = DB.all(`
            SELECT 
                date(timestamp) as date,
                SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) as incoming,
                SUM(CASE WHEN role = 'assistant' THEN 1 ELSE 0 END) as outgoing,
                COUNT(*) as total
            FROM messages
            WHERE instanceId = ? AND timestamp >= datetime('now', ?)
            GROUP BY date(timestamp)
            ORDER BY date ASC
        `, [instanceId, daysParam]);
        res.json({ success: true, data: rows, days });
    } catch (e) {
        Logger.error('GET /analytics/messages-over-time error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/analytics/channel-breakdown/:instanceId
 * Returns message counts grouped by channel
 */
router.get('/analytics/channel-breakdown/:instanceId', async (req, res) => {
    try {
        const { instanceId } = req.params;
        const rows = DB.all(`
            SELECT 
                COALESCE(channel, 'whatsapp') as channel,
                COUNT(*) as count
            FROM messages
            WHERE instanceId = ?
            GROUP BY channel
        `, [instanceId]);
        res.json({ success: true, channels: rows });
    } catch (e) {
        Logger.error('GET /analytics/channel-breakdown error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/analytics/response-times/:instanceId
 * Returns average bot response time (time between user message and bot reply)
 */
router.get('/analytics/response-times/:instanceId', async (req, res) => {
    try {
        const { instanceId } = req.params;
        // Get pairs of user message -> next assistant message to compute response times
        const rows = DB.all(`
            SELECT m1.chatId,
                   m1.timestamp as userTime,
                   MIN(m2.timestamp) as botTime
            FROM messages m1
            JOIN messages m2 ON m1.instanceId = m2.instanceId 
                AND m1.chatId = m2.chatId 
                AND m2.role = 'assistant'
                AND m2.timestamp > m1.timestamp
                AND m2.timestamp <= datetime(m1.timestamp, '+1 hour')
            WHERE m1.instanceId = ? AND m1.role = 'user'
                AND m1.timestamp >= datetime('now', '-30 days')
            GROUP BY m1.id
            LIMIT 1000
        `, [instanceId]);

        const times = rows.map(r => {
            const diff = (new Date(r.botTime).getTime() - new Date(r.userTime).getTime()) / 1000;
            return diff;
        }).filter(t => t > 0 && t < 3600);

        const avgSeconds = times.length > 0 ? times.reduce((a, b) => a + b, 0) / times.length : 0;
        const medianSeconds = times.length > 0 ? times.sort((a, b) => a - b)[Math.floor(times.length / 2)] : 0;
        const under30s = times.filter(t => t <= 30).length;
        const under60s = times.filter(t => t <= 60).length;
        const under300s = times.filter(t => t <= 300).length;

        res.json({
            success: true,
            responseTime: {
                avgSeconds: Math.round(avgSeconds),
                medianSeconds: Math.round(medianSeconds),
                totalSamples: times.length,
                under30s, under60s, under300s,
            }
        });
    } catch (e) {
        Logger.error('GET /analytics/response-times error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/analytics/smart-summary/:instanceId
 * Returns AI-powered summary insights about the business performance
 */
router.get('/analytics/smart-summary/:instanceId', async (req, res) => {
    try {
        const { instanceId } = req.params;
        const stats = await DB.getStats(instanceId);
        const clients = await DB.getClients(instanceId);
        const triggerLog = DB.all('SELECT COUNT(*) as count FROM trigger_log WHERE instanceId = ?', [instanceId]);
        const profiles = DB.all('SELECT COUNT(*) as count FROM client_profiles WHERE instanceId = ?', [instanceId]);
        const seqActive = DB.all("SELECT COUNT(*) as count FROM client_sequences WHERE status = 'active'");

        // Lead velocity: new leads in last 7 days vs previous 7 days
        const newThisWeek = DB.all("SELECT COUNT(*) as c FROM clients WHERE instanceId = ? AND createdAt >= datetime('now', '-7 days')", [instanceId]);
        const newPrevWeek = DB.all("SELECT COUNT(*) as c FROM clients WHERE instanceId = ? AND createdAt >= datetime('now', '-14 days') AND createdAt < datetime('now', '-7 days')", [instanceId]);

        const thisWeekCount = newThisWeek[0]?.c || 0;
        const prevWeekCount = newPrevWeek[0]?.c || 0;
        const velocityChange = prevWeekCount > 0 ? Math.round(((thisWeekCount - prevWeekCount) / prevWeekCount) * 100) : (thisWeekCount > 0 ? 100 : 0);

        // Conversion rate
        const totalClients = clients.length;
        const bookedClients = clients.filter(c => c.leadStatus === 'booked').length;
        const conversionRate = totalClients > 0 ? Math.round((bookedClients / totalClients) * 100) : 0;

        // Active/inactive leads
        const now = Date.now();
        const activeLeads = clients.filter(c => {
            if (['booked', 'junk'].includes(c.leadStatus)) return false;
            const lastMsg = c.lastMessageTime ? new Date(c.lastMessageTime).getTime() : 0;
            return (now - lastMsg) < 3 * 24 * 60 * 60 * 1000; // 3 days
        }).length;
        const staleLeads = clients.filter(c => {
            if (['booked', 'junk'].includes(c.leadStatus)) return false;
            const lastMsg = c.lastMessageTime ? new Date(c.lastMessageTime).getTime() : 0;
            return (now - lastMsg) >= 3 * 24 * 60 * 60 * 1000;
        }).length;

        // Messages today
        const msgsToday = stats.messagesToday || 0;

        res.json({
            success: true,
            summary: {
                totalClients,
                conversionRate,
                bookedClients,
                activeLeads,
                staleLeads,
                msgsToday,
                thisWeekLeads: thisWeekCount,
                velocityChange,
                triggersExecuted: triggerLog[0]?.count || 0,
                profilesBuilt: profiles[0]?.count || 0,
                activeSequences: seqActive[0]?.count || 0,
                statsByStatus: stats.statsByStatus || {},
            }
        });
    } catch (e) {
        Logger.error('GET /analytics/smart-summary error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * GET /api/analytics/leads-over-time/:instanceId?days=30
 * Returns new leads created per day
 */
router.get('/analytics/leads-over-time/:instanceId', async (req, res) => {
    try {
        const { instanceId } = req.params;
        const days = Math.min(Math.max(parseInt(req.query.days) || 30, 1), 365);
        const daysParam = '-' + days + ' days';
        const rows = DB.all(`
            SELECT date(createdAt) as date, COUNT(*) as count
            FROM clients
            WHERE instanceId = ? AND createdAt >= datetime('now', ?)
            GROUP BY date(createdAt)
            ORDER BY date ASC
        `, [instanceId, daysParam]);
        res.json({ success: true, data: rows });
    } catch (e) {
        Logger.error('GET /analytics/leads-over-time error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// Templates (Quick Replies)
// =============================================

router.get('/templates/:instanceId', async (req, res) => {
    try {
        const templates = await DB.getTemplates(req.params.instanceId);
        res.json({ success: true, templates });
    } catch (e) {
        Logger.error('GET /templates error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/templates/:instanceId', async (req, res) => {
    try {
        const { label, text } = req.body;
        if (!label || !text) {
            return res.status(400).json({ success: false, error: 'label and text are required' });
        }
        const template = await DB.createTemplate(req.params.instanceId, label, text);
        res.json({ success: true, template });
    } catch (e) {
        Logger.error('POST /templates error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.delete('/templates/:instanceId/:templateId', async (req, res) => {
    try {
        await DB.deleteTemplate(req.params.templateId);
        res.json({ success: true });
    } catch (e) {
        Logger.error('DELETE /templates error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// Send Message (for Quick Replies in Kanban)
// =============================================

router.post('/clients/:instanceId/:chatId/send-message', async (req, res) => {
    try {
        const { instanceId, chatId } = req.params;
        const { text, channel } = req.body;
        if (!text) {
            return res.status(400).json({ success: false, error: 'text is required' });
        }

        const decodedChatId = decodeURIComponent(chatId);
        const ChannelRouter = require('../services/channel-router.service');
        const success = await ChannelRouter.sendMessage(instanceId, decodedChatId, text, channel || null);

        if (!success) {
            return res.status(500).json({ success: false, error: 'Failed to send message' });
        }

        res.json({ success: true });
    } catch (e) {
        Logger.error('POST /clients send-message error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// Lead Tags
// =============================================

router.put('/clients/:instanceId/:chatId/tags', async (req, res) => {
    try {
        const { tags } = req.body;
        if (!Array.isArray(tags)) {
            return res.status(400).json({ success: false, error: 'tags must be an array of strings' });
        }
        await DB.updateClientTags(req.params.instanceId, decodeURIComponent(req.params.chatId), tags);
        res.json({ success: true });
    } catch (e) {
        Logger.error('PUT /clients tags error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// Web Push Notifications
// =============================================

router.get('/push/vapid-public-key', (req, res) => {
    PushService.init();
    const key = PushService.getPublicKey();
    if (!key) {
        return res.status(500).json({ success: false, error: 'VAPID not initialized' });
    }
    res.json({ success: true, publicKey: key });
});

router.post('/push/subscribe', async (req, res) => {
    try {
        const { subscription, instanceId } = req.body;
        if (!subscription || !subscription.endpoint || !subscription.keys) {
            return res.status(400).json({ success: false, error: 'Invalid subscription object' });
        }
        await DB.savePushSubscription(
            subscription.endpoint,
            subscription.keys.p256dh,
            subscription.keys.auth,
            instanceId || null
        );
        res.json({ success: true });
    } catch (e) {
        Logger.error('POST /push/subscribe error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/push/unsubscribe', async (req, res) => {
    try {
        const { endpoint } = req.body;
        if (!endpoint) {
            return res.status(400).json({ success: false, error: 'endpoint required' });
        }
        await DB.deletePushSubscription(endpoint);
        res.json({ success: true });
    } catch (e) {
        Logger.error('POST /push/unsubscribe error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// Test push notification (for debugging)
router.post('/push/test', async (req, res) => {
    try {
        const { instanceId } = req.body;
        await PushService.sendToAll(instanceId || null, {
            type: 'test',
            title: '🔔 Тестовое уведомление',
            body: 'Push-уведомления работают корректно!',
        });
        res.json({ success: true });
    } catch (e) {
        Logger.error('POST /push/test error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// PERSONALIZATION Routes
// =============================================

const PersonalizationService = require('../services/personalization.service');
const LanguageService = require('../services/language.service');
const ChannelRouterService = require('../services/channel-router.service');

router.get('/personalization/profile/:instanceId/:chatId', async (req, res) => {
    try {
        const profile = await DB.getClientProfile(req.params.instanceId, decodeURIComponent(req.params.chatId));
        res.json({ success: true, profile });
    } catch (e) {
        Logger.error('GET /personalization/profile error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/personalization/profile/:instanceId/:chatId', async (req, res) => {
    try {
        const profile = await PersonalizationService.buildClientProfile(req.params.instanceId, decodeURIComponent(req.params.chatId));
        res.json({ success: true, profile });
    } catch (e) {
        Logger.error('POST /personalization/profile error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.get('/personalization/contact-time/:instanceId/:chatId', async (req, res) => {
    try {
        const data = await PersonalizationService.getOptimalContactTime(req.params.instanceId, decodeURIComponent(req.params.chatId));
        res.json({ success: true, data });
    } catch (e) {
        Logger.error('GET /personalization/contact-time error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/personalization/offer/:instanceId/:chatId', async (req, res) => {
    try {
        const offer = await PersonalizationService.generatePersonalizedOffer(req.params.instanceId, decodeURIComponent(req.params.chatId));
        res.json({ success: true, offer });
    } catch (e) {
        Logger.error('POST /personalization/offer error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.get('/personalization/pricing/:instanceId/:chatId', async (req, res) => {
    try {
        const pricing = await PersonalizationService.getDynamicPricing(req.params.instanceId, decodeURIComponent(req.params.chatId));
        res.json({ success: true, pricing });
    } catch (e) {
        Logger.error('GET /personalization/pricing error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// SMART TRIGGERS Routes
// =============================================

router.get('/triggers/:instanceId', async (req, res) => {
    try {
        const triggers = await DB.getTriggers(req.params.instanceId);
        res.json({ success: true, triggers });
    } catch (e) {
        Logger.error('GET /triggers error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/triggers/:instanceId', async (req, res) => {
    try {
        const trigger = await DB.createTrigger(req.params.instanceId, req.body);
        res.json({ success: true, trigger });
    } catch (e) {
        Logger.error('POST /triggers error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.put('/triggers/:instanceId/:triggerId', async (req, res) => {
    try {
        const trigger = await DB.updateTrigger(req.params.triggerId, req.body);
        res.json({ success: true, trigger });
    } catch (e) {
        Logger.error('PUT /triggers error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.delete('/triggers/:instanceId/:triggerId', async (req, res) => {
    try {
        await DB.deleteTrigger(req.params.triggerId);
        res.json({ success: true });
    } catch (e) {
        Logger.error('DELETE /triggers error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.get('/triggers/:instanceId/log', async (req, res) => {
    try {
        const log = await DB.getTriggerLog(req.params.instanceId);
        res.json({ success: true, log });
    } catch (e) {
        Logger.error('GET /triggers/log error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// SEQUENCES Routes
// =============================================

router.get('/sequences/:instanceId', async (req, res) => {
    try {
        const sequences = await DB.getSequences(req.params.instanceId);
        res.json({ success: true, sequences });
    } catch (e) {
        Logger.error('GET /sequences error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/sequences/:instanceId', async (req, res) => {
    try {
        const sequence = await DB.createSequence(req.params.instanceId, req.body);
        res.json({ success: true, sequence });
    } catch (e) {
        Logger.error('POST /sequences error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.put('/sequences/:instanceId/:seqId', async (req, res) => {
    try {
        const sequence = await DB.updateSequence(req.params.seqId, req.body);
        res.json({ success: true, sequence });
    } catch (e) {
        Logger.error('PUT /sequences error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.delete('/sequences/:instanceId/:seqId', async (req, res) => {
    try {
        await DB.deleteSequence(req.params.seqId);
        res.json({ success: true });
    } catch (e) {
        Logger.error('DELETE /sequences error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.get('/sequences/:instanceId/:seqId/steps', async (req, res) => {
    try {
        const steps = await DB.getSequenceSteps(req.params.seqId);
        res.json({ success: true, steps });
    } catch (e) {
        Logger.error('GET /sequences/steps error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/sequences/:instanceId/:seqId/steps', async (req, res) => {
    try {
        const step = await DB.addSequenceStep(req.params.seqId, req.body);
        res.json({ success: true, step });
    } catch (e) {
        Logger.error('POST /sequences/steps error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.put('/sequences/:instanceId/:seqId/steps/:stepId', async (req, res) => {
    try {
        const step = await DB.updateSequenceStep(req.params.stepId, req.body);
        res.json({ success: true, step });
    } catch (e) {
        Logger.error('PUT /sequences/steps error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.delete('/sequences/:instanceId/:seqId/steps/:stepId', async (req, res) => {
    try {
        await DB.deleteSequenceStep(req.params.stepId);
        res.json({ success: true });
    } catch (e) {
        Logger.error('DELETE /sequences/steps error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/sequences/:instanceId/:seqId/assign/:chatId', async (req, res) => {
    try {
        const result = await DB.assignClientToSequence(req.params.instanceId, decodeURIComponent(req.params.chatId), parseInt(req.params.seqId));
        res.json({ success: true, clientSequence: result });
    } catch (e) {
        Logger.error('POST /sequences/assign error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/sequences/:instanceId/:seqId/bulk-assign', async (req, res) => {
    try {
        const { chatIds } = req.body;
        if (!Array.isArray(chatIds)) return res.status(400).json({ success: false, error: 'chatIds array required' });
        const results = [];
        for (const chatId of chatIds) {
            const r = await DB.assignClientToSequence(req.params.instanceId, chatId, parseInt(req.params.seqId));
            results.push(r);
        }
        res.json({ success: true, count: results.length });
    } catch (e) {
        Logger.error('POST /sequences/bulk-assign error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// CHANNELS Routes
// =============================================

router.get('/channels/:instanceId/status', async (req, res) => {
    try {
        const status = await ChannelRouterService.getChannelStatus(req.params.instanceId);
        res.json({ success: true, channels: status });
    } catch (e) {
        Logger.error('GET /channels/status error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/channels/:instanceId/telegram/test', async (req, res) => {
    try {
        const TelegramService = require('../services/telegram.service');
        const restarted = await TelegramService.restartBot(parseInt(req.params.instanceId));
        res.json({ success: restarted });
    } catch (e) {
        Logger.error('POST /channels/telegram/test error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/channels/:instanceId/email/test', async (req, res) => {
    try {
        const EmailService = require('../services/email.service');
        const result = await EmailService.testSmtp(parseInt(req.params.instanceId));
        res.json(result);
    } catch (e) {
        Logger.error('POST /channels/email/test error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/channels/:instanceId/vk/test', async (req, res) => {
    try {
        const VkService = require('../services/vk.service');
        const restarted = await VkService.restartBot(parseInt(req.params.instanceId));
        res.json({ success: restarted });
    } catch (e) {
        Logger.error('POST /channels/vk/test error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/channels/:instanceId/max/test', async (req, res) => {
    try {
        const MaxService = require('../services/max.service');
        const restarted = await MaxService.restartBot(parseInt(req.params.instanceId));
        res.json({ success: restarted });
    } catch (e) {
        Logger.error('POST /channels/max/test error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// LANGUAGE Routes
// =============================================

router.post('/language/detect', (req, res) => {
    try {
        const { text } = req.body;
        const language = LanguageService.detectLanguage(text || '');
        const name = LanguageService.getLanguageName(language);
        res.json({ success: true, language, name });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/language/translate', async (req, res) => {
    try {
        const { text, from, to, instanceId } = req.body;
        let instanceConfig = {};
        if (instanceId) {
            instanceConfig = await DB.getInstance(instanceId) || {};
        }
        const translated = await LanguageService.translateMessage(text, from, to, instanceConfig);
        res.json({ success: true, translated });
    } catch (e) {
        Logger.error('POST /language/translate error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// KNOWLEDGE BASE (RAG) Routes
// =============================================

const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const knowledgeBaseUpload = upload.fields([
    { name: 'files', maxCount: 10 },
    { name: 'file', maxCount: 10 }
]);
const RAGService = require('../services/rag.service');
const DocumentQueue = require('../queues/document-queue');

// GET /api/knowledge-base/:instanceId - List all uploaded files
router.get('/knowledge-base/:instanceId', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        
        const files = await DB.getKnowledgeBaseFiles(instanceId);
        const stats = await RAGService.getStats(instanceId);
        
        res.json({ 
            success: true, 
            files,
            stats
        });
    } catch (e) {
        Logger.error('GET /knowledge-base error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// POST /api/knowledge-base/:instanceId/upload - Upload document
router.post('/knowledge-base/:instanceId/upload', knowledgeBaseUpload, async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }

        const files = [
            ...(Array.isArray(req.files) ? req.files : []),
            ...((req.files && req.files.files) || []),
            ...((req.files && req.files.file) || []),
            ...(req.file ? [req.file] : [])
        ];
        if (files.length === 0) {
            return res.status(400).json({ success: false, error: 'Файлы не загружены' });
        }

        const allowedTypes = [
            'application/pdf',
            'text/plain',
            'text/csv',
            'text/markdown',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'image/png',
            'image/jpeg',
            'image/jpg'
        ];

        const results = [];
        for (const file of files) {
            if (!allowedTypes.includes(file.mimetype)) {
                results.push({ originalName: file.originalname, success: false, error: `Unsupported format: ${file.mimetype}` });
                continue;
            }

            if (DocumentQueue.isAvailable()) {
                const jobId = await DocumentQueue.addDocumentJob(instanceId, file.buffer, file.originalname, file.mimetype);
                if (jobId) {
                    results.push({ originalName: file.originalname, success: true, jobId, queued: true });
                    continue;
                }
            }

            const startTime = Date.now();
            const result = await RAGService.processDocument(
                instanceId,
                file.buffer,
                file.originalname,
                file.mimetype
            );
            const processingTime = ((Date.now() - startTime) / 1000).toFixed(2);

            results.push({
                originalName: file.originalname,
                ...result,
                processingTime: result.success ? `${processingTime}s` : undefined
            });
        }

        const hasSuccess = results.some(r => r.success);
        const hasFailure = results.some(r => !r.success);

        if (hasSuccess && !hasFailure) {
            res.json({ success: true, results });
        } else if (hasSuccess && hasFailure) {
            res.json({ success: true, results, partial: true });
        } else {
            const statusCode = results[0]?.isDuplicate ? 409 : 400;
            res.status(statusCode).json({ success: false, results });
        }
    } catch (e) {
        Logger.error('POST /knowledge-base/upload error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// GET /api/knowledge-base/:instanceId/upload-status/:jobId - Check upload job status
router.get('/knowledge-base/:instanceId/upload-status/:jobId', async (req, res) => {
    try {
        const { jobId } = req.params;
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        const status = await DocumentQueue.getJobStatus(instanceId, jobId);
        if (!status) {
            return res.status(404).json({ success: false, error: 'Job not found' });
        }
        res.json({ success: true, ...status });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// DELETE /api/knowledge-base/:instanceId/:fileId - Delete document
router.delete('/knowledge-base/:instanceId/:fileId', async (req, res) => {
    try {
        const fileId = parseInt(req.params.fileId);
        const instanceId = parseInt(req.params.instanceId);
        
        if (isNaN(fileId) || isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid fileId or instanceId' });
        }
        
        const result = await DB.deleteKnowledgeBaseFile(fileId, instanceId);
        res.json({ success: true, message: 'Document and all chunks deleted', ...result });
    } catch (e) {
        Logger.error('DELETE /knowledge-base error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// POST /api/knowledge-base/:instanceId/search - Search knowledge base
router.post('/knowledge-base/:instanceId/search', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        
        const { query, searchType = 'hybrid', k = 5 } = req.body;
        
        if (!query) {
            return res.status(400).json({ success: false, error: 'query is required' });
        }
        
        const searchResult = await RAGService.runSearchPipeline(instanceId, query, {
            searchType,
            k
        });
        const results = searchResult.effectiveResults;
        
        res.json({ 
            success: true, 
            query,
            searchType: searchResult.searchType,
            responseTimeMs: searchResult.responseTimeMs,
            resultsCount: results.length,
            results: results.map(r => ({
                id: r.id,
                text: r.text,
                section: r.section,
                originalName: r.originalName,
                score: r.combinedScore || r.score,
                keywordScore: r.keywordScore,
                vectorScore: r.vectorScore,
                searchType: r.searchType,
                reranked: r.reranked || false
            }))
        });
    } catch (e) {
        Logger.error('POST /knowledge-base/search error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// POST /api/knowledge-base/:instanceId/rebuild-embeddings - Rebuild missing embeddings
router.post('/knowledge-base/:instanceId/rebuild-embeddings', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        
        const result = await RAGService.rebuildEmbeddings(instanceId);
        res.json(result);
    } catch (e) {
        Logger.error('POST /knowledge-base/rebuild-embeddings error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// GET /api/knowledge-base/:instanceId/stats - Get RAG statistics
router.get('/knowledge-base/:instanceId/stats', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        
        const stats = await RAGService.getStats(instanceId);
        res.json({ success: true, stats });
    } catch (e) {
        Logger.error('GET /knowledge-base/stats error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// GET /api/knowledge-base/:instanceId/document/:kbId/chunks - Get document chunks
router.get('/knowledge-base/:instanceId/document/:kbId/chunks', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        const kbId = parseInt(req.params.kbId);
        if (isNaN(instanceId) || isNaN(kbId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId or kbId' });
        }
        const chunks = await RAGService.getDocumentChunks(instanceId, kbId);
        res.json({ success: true, chunks });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// DELETE /api/knowledge-base/:instanceId/chunks/:chunkId - Delete a single chunk
router.delete('/knowledge-base/:instanceId/chunks/:chunkId', async (req, res) => {
    try {
        const chunkId = parseInt(req.params.chunkId);
        if (isNaN(chunkId)) {
            return res.status(400).json({ success: false, error: 'Invalid chunkId' });
        }
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        const result = await RAGService.deleteChunk(instanceId, chunkId);
        res.json({ success: true, message: 'Chunk deleted', ...result });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// PUT /api/knowledge-base/:instanceId/chunks/:chunkId - Update a chunk
router.put('/knowledge-base/:instanceId/chunks/:chunkId', async (req, res) => {
    try {
        const chunkId = parseInt(req.params.chunkId);
        if (isNaN(chunkId)) {
            return res.status(400).json({ success: false, error: 'Invalid chunkId' });
        }
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        const { text, section } = req.body;
        if (!text) {
            return res.status(400).json({ success: false, error: 'text is required' });
        }
        const result = await RAGService.updateChunk(instanceId, chunkId, text, section);
        res.json({ success: true, message: 'Chunk updated', ...result });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// GET /api/knowledge-base/:instanceId/analytics - Get RAG search analytics
router.get('/knowledge-base/:instanceId/analytics', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        const analytics = DB.getRAGSearchAnalytics(instanceId);
        res.json({ success: true, analytics });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// POST /api/knowledge-base/:instanceId/migrate-embeddings - Recreate vector table with new dimensions
router.post('/knowledge-base/:instanceId/migrate-embeddings', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        const { dimensions } = req.body;
        if (!dimensions || dimensions < 1) {
            return res.status(400).json({ success: false, error: 'dimensions is required (positive integer)' });
        }
        const result = await RAGService.migrateEmbeddings(dimensions);
        res.json(result);
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// GET /api/knowledge-base/:instanceId/versions/:originalName - Get document version history
router.get('/knowledge-base/:instanceId/versions/:originalName', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);
        const originalName = req.params.originalName;
        if (isNaN(instanceId)) {
            return res.status(400).json({ success: false, error: 'Invalid instanceId' });
        }
        const versions = await DB.getAllKnowledgeBaseVersions(instanceId, originalName);
        res.json({ success: true, versions });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// =============================================
// YOOKASSA PAYMENTS Routes
// =============================================

const YookassaService = require('../services/yookassa.service');

router.get('/payments/:instanceId', async (req, res) => {
    try {
        const payments = await DB.getPaymentsByInstance(parseInt(req.params.instanceId));
        res.json({ success: true, payments });
    } catch (e) {
        Logger.error('GET /payments error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

router.post('/payments/:instanceId/create', async (req, res) => {
    try {
        const { chatId, amount, description } = req.body;
        if (!chatId || !amount) {
            return res.status(400).json({ success: false, error: 'chatId and amount are required' });
        }
        const result = await YookassaService.createPaymentLink(
            parseInt(req.params.instanceId), chatId, parseFloat(amount), description || 'Оплата'
        );
        res.json({ success: true, ...result });
    } catch (e) {
        Logger.error('POST /payments/create error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

// YooKassa Webhook — called by YooKassa servers when payment status changes
router.post('/payments/webhook', async (req, res) => {
    try {
        const event = req.body;
        Logger.info('[YooKassa Webhook] Received event:', JSON.stringify(event).substring(0, 200));

        if (event.event === 'payment.succeeded' && event.object) {
            const payment = event.object;
            const paymentId = payment.id;
            const metadata = payment.metadata || {};
            const instanceId = parseInt(metadata.instanceId);
            const chatId = metadata.chatId;

            // Update payment status in DB
            await DB.updatePaymentStatus(paymentId, 'succeeded');
            Logger.success(`[YooKassa] Оплата ${paymentId} успешна! Chat: ${chatId}`);

            if (instanceId && chatId) {
                // Update lead status to 'booked'
                try {
                    await DB.updateClientStatus(instanceId, chatId, 'booked', 'Оплата получена через ЮKassa', 'system');
                    Logger.success(`[YooKassa] Лид ${chatId} переведён в "booked" после оплаты`);
                } catch (e) {
                    Logger.warn('[YooKassa] Failed to update lead status:', e.message);
                }

                // Send confirmation message to client
                try {
                    const instanceConfig = await DB.getInstance(instanceId);
                    if (instanceConfig && instanceConfig.greenApiInstance && instanceConfig.greenApiToken) {
                        const amount = payment.amount?.value || '?';
                        const confirmMsg = `✅ Ваш платёж на сумму ${amount} ₽ успешно принят! Спасибо за покупку! 🎉\n\nМы уже начинаем работу. Если есть вопросы — пишите в любое время.`;
                        await GreenApiService.sendMessage(
                            instanceConfig.greenApiInstance,
                            instanceConfig.greenApiToken,
                            chatId,
                            confirmMsg,
                            instanceConfig.greenApiUrl
                        );
                        // Save the confirmation message
                        await DB.saveMessage(instanceId, chatId, 'Bot', confirmMsg, 'assistant', 'Автоматическое подтверждение оплаты ЮKassa');
                    }
                } catch (e) {
                    Logger.warn('[YooKassa] Failed to send confirmation message:', e.message);
                }
            }
        } else if (event.event === 'payment.canceled' && event.object) {
            await DB.updatePaymentStatus(event.object.id, 'canceled');
            Logger.warn(`[YooKassa] Оплата ${event.object.id} отменена`);
        }

        // YooKassa expects 200 OK
        res.status(200).json({ success: true });
    } catch (e) {
        Logger.error('[YooKassa Webhook] Error:', e);
        res.status(200).json({ success: true }); // Always return 200 to YooKassa
    }
});

// =============================================
// REVENUE FORECASTING Routes
// =============================================

router.get('/analytics/forecast/:instanceId', async (req, res) => {
    try {
        const instanceId = parseInt(req.params.instanceId);

        // Get all clients with profiles for this instance
        const clients = await DB.all(`
            SELECT c.chatId, c.senderName, c.leadStatus, c.createdAt, c.updatedAt,
                   p.budget, p.conversionProbability, p.needs
            FROM clients c
            LEFT JOIN client_profiles p ON c.instanceId = p.instanceId AND c.chatId = p.chatId
            WHERE c.instanceId = ? AND c.leadStatus IN ('qualified', 'audit', 'offer')
            ORDER BY p.conversionProbability DESC
        `, [instanceId]);

        let totalPipelineValue = 0;
        let weightedPipelineValue = 0;
        const deals = [];

        for (const client of clients) {
            // Parse budget (try to extract number)
            let budget = 0;
            if (client.budget) {
                const match = client.budget.replace(/\s/g, '').match(/(\d+[\.,]?\d*)/);
                if (match) budget = parseFloat(match[1].replace(',', '.'));
            }

            const probability = client.conversionProbability || 0;
            const weighted = budget * probability;

            totalPipelineValue += budget;
            weightedPipelineValue += weighted;

            deals.push({
                chatId: client.chatId,
                name: client.senderName,
                status: client.leadStatus,
                budget: budget,
                probability: Math.round(probability * 100),
                weightedValue: Math.round(weighted),
                needs: client.needs || 'Не определено'
            });
        }

        // Conversion stats
        const totalLeads = await DB.get('SELECT COUNT(*) as cnt FROM clients WHERE instanceId = ?', [instanceId]);
        const bookedLeads = await DB.get("SELECT COUNT(*) as cnt FROM clients WHERE instanceId = ? AND leadStatus = 'booked'", [instanceId]);
        const conversionRate = totalLeads.cnt > 0 ? (bookedLeads.cnt / totalLeads.cnt * 100).toFixed(1) : 0;

        // Recent payments
        const payments = await DB.getPaymentsByInstance(instanceId);
        const successfulPayments = payments.filter(p => p.status === 'succeeded');
        const totalRevenue = successfulPayments.reduce((sum, p) => sum + p.amount, 0);

        res.json({
            success: true,
            forecast: {
                totalPipelineValue: Math.round(totalPipelineValue),
                weightedPipelineValue: Math.round(weightedPipelineValue),
                activeDeals: deals.length,
                conversionRate: parseFloat(conversionRate),
                totalRevenue: Math.round(totalRevenue),
                completedDeals: bookedLeads.cnt,
                deals: deals.slice(0, 20) // Top 20 deals
            }
        });
    } catch (e) {
        Logger.error('GET /analytics/forecast error:', e);
        res.status(500).json({ success: false, error: e.message });
    }
});

module.exports = router;
