const Logger = require('../utils/logger');
const AIService = require('./ai.service');
const DB = require('./database.service');
const CRMService = require('./crm.service');
const GreenApiService = require('./green-api.service');
const PushService = require('./push.service');
const LanguageService = require('./language.service');
const PersonalizationService = require('./personalization.service');

class WhatsAppService {
    constructor() {
        this.queue = new Map(); // "instanceId:chatId" -> { timer, lastText }
        this.delayTime = 1000 * 5; // 5 seconds processing delay (simulated typing)
    }

    async processWebhook(body, instanceId) {
        const events = body.events || [body];

        for (const event of events) {
            // Only process INCOMING text messages — ignore outgoing, status, etc.
            if (event.typeWebhook === 'incomingMessageReceived') {
                const messageData = event.messageData;
                const sender = event.senderData;
                if (messageData.typeMessage === 'textMessage') {
                    await this._handleIncomingMessage(
                        instanceId,
                        sender.chatId,
                        sender.senderName,
                        messageData.textMessageData.textMessage
                    );
                } else if (['imageMessage', 'videoMessage', 'documentMessage', 'audioMessage', 'extendedTextMessage'].includes(messageData.typeMessage)) {
                    // Extract text for extendedTextMessage if present, otherwise just indicate media
                    const text = messageData?.extendedTextMessageData?.text || `[Пользователь отправил медиафайл/вложение: ${messageData.typeMessage}]`;
                    await this._handleIncomingMessage(
                        instanceId,
                        sender.chatId,
                        sender.senderName,
                        text
                    );
                }
            } else if (event.typeWebhook === 'stateInstanceChanged') {
                // Log instance state changes for monitoring
                const state = event.stateInstance;
                Logger.info(`[Instance ${instanceId}] WhatsApp state changed: ${state}`);
            }
            // Silently ignore: outgoingMessageReceived, outgoingAPIMessageReceived, deviceWebhook, etc.
        }
    }

    async _handleIncomingMessage(instanceId, chatId, senderName, text) {
        Logger.info(`[Instance ${instanceId}] Msg from ${senderName}: ${text}`);

        // 1. Save User Message — detect if this is a NEW lead
        const existing = await DB.getClient(instanceId, chatId);
        const isNewLead = !existing || !existing.lastMessageTime;

        if (!existing) {
            await DB.getOrCreateClient(instanceId, chatId, senderName);
        }

        await DB.saveMessage(instanceId, chatId, senderName, text, 'user');

        // 2. Add to Queue (Debounce) — key includes instanceId to avoid cross-instance conflicts.
        // This must happen before optional side effects so AI replies are never blocked by push providers.
        const queueKey = `${instanceId}:${chatId}`;
        if (this.queue.has(queueKey)) {
            clearTimeout(this.queue.get(queueKey).timer);
        }

        this.queue.set(queueKey, {
            timer: setTimeout(() => this._processQueueItem(instanceId, chatId, queueKey), this.delayTime),
            lastText: text
        });
        Logger.info(`[Instance ${instanceId}] Queued AI reply for ${chatId} in ${this.delayTime / 1000}s`);

        // 3. Push notification for new lead. Fire-and-forget: stale browser subscriptions
        // must not delay or cancel the WhatsApp AI response pipeline.
        if (isNewLead) {
            PushService.notifyNewLead(instanceId, senderName, chatId)
                .catch((e) => Logger.warn('[Push] Failed to send new lead notification:', e.message));
        }
    }

    async _processQueueItem(instanceId, chatId, queueKey) {
        // Save lastText BEFORE deleting from queue (needed for keyword triggers)
        const queueItem = this.queue.get(queueKey);
        const lastText = queueItem?.lastText || '';
        this.queue.delete(queueKey);

        try {
            Logger.info(`[Instance ${instanceId}] Processing AI reply for ${chatId}`);
            // 1. Get Context
            const history = await DB.getClientHistory(instanceId, chatId, 20);
            const client = await DB.getOrCreateClient(instanceId, chatId, 'Unknown');
            const instanceConfig = await DB.getInstance(instanceId);

            if (!instanceConfig.isActive) {
                Logger.info('Instance is paused. Ignoring.');
                return;
            }

            // 2. Check GREEN-API authorization before processing (with simple TTL cache)
            if (instanceConfig.greenApiInstance && instanceConfig.greenApiToken) {
                try {
                    this._stateCache = this._stateCache || new Map();
                    // Limit cache size to prevent memory leak
                    if (this._stateCache.size > 100) {
                        const firstKey = this._stateCache.keys().next().value;
                        this._stateCache.delete(firstKey);
                    }
                    const cacheKey = instanceId;
                    const cached = this._stateCache.get(cacheKey);

                    let isAuthorized = false;

                    if (cached && (Date.now() - cached.timestamp < 30000)) {
                        isAuthorized = cached.isAuthorized;
                    } else {
                        const stateResult = await GreenApiService.getStateInstance(
                            instanceConfig.greenApiInstance, instanceConfig.greenApiToken, instanceConfig.greenApiUrl
                        );
                        isAuthorized = (stateResult.success && stateResult.data?.stateInstance === 'authorized');
                        this._stateCache.set(cacheKey, { isAuthorized, timestamp: Date.now() });
                    }

                    if (!isAuthorized) {
                        Logger.warn(`[Instance ${instanceId}] WhatsApp not authorized. Skipping reply.`);
                        return;
                    }
                } catch (e) {
                    Logger.warn(`[Instance ${instanceId}] Could not verify WhatsApp state: ${e.message}. Proceeding anyway.`);
                }
            }

            const context = {
                clientName: client.senderName,
                leadStatus: client.leadStatus,
                yclientsLink: instanceConfig.yclientsLink,
                systemPrompt: instanceConfig.systemPrompt,
                salesGoal: instanceConfig.salesGoal || 'call',
                instanceConfig: instanceConfig,
                instanceId: instanceId
            };

            // [ENHANCED] RAG Integration - activated for all statuses with conversation context
            try {
                const RAGService = require('./rag.service');
                const rag = await RAGService.buildConversationContext(instanceId, client.chatId, lastText, { k: 5 });
                context.ragContext = rag.context;
                context.ragSearched = rag.searched;

                if (context.ragContext) {
                    Logger.info(`[RAG] Found context for ${client.senderName} (hybrid search, query: "${rag.query.substring(0, 50)}...")`);
                }
            } catch (e) {
                Logger.warn('[RAG] Error searching knowledge base:', e.message);
                context.ragContext = ''; // Graceful fallback
            }

            // 3. Get AI Response (always structured with thinking)
            const aiResponse = await AIService.getResponse(history, context);

            // 4. Process the response
            let replyText = '';

            if (typeof aiResponse === 'object') {
                replyText = aiResponse.reply;

                // ====== AI THINKING & STATUS DETERMINATION ======
                if (aiResponse.thought) {
                    Logger.info(`[AI-Brain] 🧠 Internal thought for ${client.senderName}: ${aiResponse.thought}`);
                }

                if (aiResponse.status && aiResponse.status !== client.leadStatus) {
                    // AI determined a NEW status — build the reason string
                    const reason = aiResponse.statusReasoning
                        ? `AI: ${aiResponse.statusReasoning}`
                        : (aiResponse.thought ? `AI thought: ${aiResponse.thought}` : 'AI auto-detection');

                    Logger.info(`[Lead-Move] 📊 ${client.senderName}: ${client.leadStatus} → ${aiResponse.status}`);
                    Logger.info(`[Lead-Move] 💭 Reason: ${reason.substring(0, 200)}`);

                    // Update status in DB with reason
                    try {
                        await DB.updateClientStatus(instanceId, chatId, aiResponse.status, reason, 'ai');
                    } catch (statusErr) {
                        Logger.warn(`[Lead-Move] Failed to update status: ${statusErr.message}`);
                    }

                    // Push to external CRM if configured
                    try {
                        await CRMService.processLead(instanceConfig, client, aiResponse.status);
                    } catch (err) {
                        Logger.error('Failed to process CRM Lead:', err.message);
                    }
                } else if (aiResponse.status) {
                    // Status stays the same — just log that AI confirmed
                    Logger.info(`[Lead-Status] ✅ ${client.senderName}: confirmed at "${aiResponse.status}"`);
                }

                // Handle actions
                if (aiResponse.action === 'send_yclients' && instanceConfig.yclientsLink) {
                    replyText += `\n\n📅 Записаться можно тут: ${instanceConfig.yclientsLink}`;
                }

                if (aiResponse.action === 'generate_payment') {
                    try {
                        const amount = parseFloat(aiResponse.amount) || 1000;
                        const desc = aiResponse.payment_description || 'Оплата заказа';
                        const YookassaService = require('./yookassa.service');

                        const paymentLink = await YookassaService.createPaymentLink(instanceId, chatId, amount, desc);
                        replyText += `\n\n💳 Оплатить защищенно можно по ссылке: ${paymentLink.confirmationUrl}`;
                    } catch (e) {
                        Logger.warn(`[Payment] Failed to generate link: ${e.message}`);
                    }
                }

                if (aiResponse.action === 'human_help') {
                    Logger.warn(`[Alert] 🚨 Client ${client.senderName} (${chatId}) needs HUMAN help! AI flagged human_help.`);
                    // Push notification to all managers
                    try {
                        await PushService.notifyHumanHelp(instanceId, client.senderName, chatId);
                    } catch (e) {
                        Logger.warn('[Push] Failed to send human_help notification:', e.message);
                    }
                }

            } else {
                // Fallback text
                replyText = aiResponse;
            }

            // 5. Send Reply
            if (replyText) {
                await this._sendMessage(instanceConfig, chatId, replyText);
                // Save bot message with AI's thinking attached
                await DB.saveMessage(
                    instanceId,
                    chatId,
                    'Bot',
                    replyText,
                    'assistant',
                    aiResponse.thought || null
                );
            }

            // [NEW] Check keyword triggers
            try {
                const SmartTriggersService = require('./smart-triggers.service');
                await SmartTriggersService.checkKeywordTriggers(instanceId, chatId, lastText);
            } catch (e) {
                Logger.warn('[WhatsApp] Keyword trigger check failed:', e.message);
            }

            // [NEW] Pause sequences if client replied
            try {
                const SequenceService = require('./sequence.service');
                await SequenceService.onClientReply(instanceId, chatId);
            } catch (e) {
                Logger.warn('[WhatsApp] Sequence pause failed:', e.message);
            }

            // [NEW] Update contact times & digital twin periodically
            try {
                if (await PersonalizationService.shouldUpdateProfile(instanceId, chatId)) {
                    PersonalizationService.buildClientProfile(instanceId, chatId).catch(() => { });
                }
                PersonalizationService.analyzeContactTimes(instanceId, chatId).catch(() => { });
            } catch (e) {
                Logger.warn('[WhatsApp] Personalization update failed:', e.message);
            }

            // [NEW] Detect language
            try {
                const lastUserMsg = (await DB.getClientHistory(instanceId, chatId, 1))[0];
                if (lastUserMsg && lastUserMsg.role === 'user') {
                    const lang = LanguageService.detectLanguage(lastUserMsg.content);
                    if (lang) {
                        await DB.updateClientLanguage(instanceId, chatId, lang);
                    }
                }
            } catch (e) { /* ignore */ }

        } catch (err) {
            Logger.error('Error processing queue item:', err);
        }
    }

    async _sendMessage(instanceConfig, chatId, text) {
        const result = await GreenApiService.sendMessage(
            instanceConfig.greenApiInstance,
            instanceConfig.greenApiToken,
            instanceConfig.greenApiUrl,
            chatId,
            text
        );
        if (!result.success) {
            throw new Error(`GREEN-API sendMessage failed: ${result.error}`);
        }
        return result.data;
    }

}

module.exports = new WhatsAppService();

