const Logger = require('../utils/logger');
const DB = require('./database.service');

class TelegramService {
    constructor() {
        this._bots = new Map(); // instanceId -> bot
        this._TelegramBot = null;
    }

    async start() {
        try {
            this._TelegramBot = require('node-telegram-bot-api');
        } catch (e) {
            Logger.warn('[Telegram] node-telegram-bot-api not installed. Telegram integration disabled.');
            return;
        }

        const instances = await DB.getInstances();
        for (const instance of instances) {
            if (instance.telegramBotToken && instance.isActive) {
                await this._startBot(instance);
            }
        }
        Logger.info(`[Telegram] 🤖 Telegram service initialized (${this._bots.size} bot(s))`);
    }

    async _startBot(instance) {
        if (!this._TelegramBot || !instance.telegramBotToken) return;
        if (this._bots.has(instance.id)) {
            await this._stopBot(instance.id);
        }

        try {
            const bot = new this._TelegramBot(instance.telegramBotToken, { polling: true });

            bot.on('message', async (msg) => {
                try {
                    await this._handleMessage(instance.id, msg);
                } catch (e) {
                    Logger.error(`[Telegram] Message handling error:`, e.message);
                }
            });

            bot.on('polling_error', (err) => {
                Logger.warn(`[Telegram] Polling error for instance ${instance.id}: ${err.message}`);
            });

            // Get bot info
            try {
                const me = await bot.getMe();
                if (me.username && me.username !== instance.telegramBotUsername) {
                    await DB.updateInstance(instance.id, { telegramBotUsername: me.username });
                }
                Logger.info(`[Telegram] ✅ Bot @${me.username} started for instance ${instance.id}`);
            } catch (e) {
                Logger.warn(`[Telegram] Could not get bot info:`, e.message);
            }

            this._bots.set(instance.id, bot);
        } catch (e) {
            Logger.error(`[Telegram] Failed to start bot for instance ${instance.id}:`, e.message);
        }
    }

    async _stopBot(instanceId) {
        const bot = this._bots.get(instanceId);
        if (bot) {
            try {
                await bot.stopPolling();
            } catch (e) { /* ignore */ }
            this._bots.delete(instanceId);
        }
    }

    async _handleMessage(instanceId, msg) {
        if (!msg.text || msg.from.is_bot) return;

        const telegramChatId = String(msg.chat.id);
        const senderName = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username || 'Telegram User';
        const text = msg.text;

        Logger.info(`[Telegram] [Instance ${instanceId}] Msg from ${senderName}: ${text}`);

        // Find or create client
        let client = await DB.getClientByTelegram(instanceId, telegramChatId);
        if (!client) {
            // Create a chatId for internal use: tg_<telegramChatId>
            const internalChatId = `tg_${telegramChatId}`;
            client = await DB.getOrCreateClient(instanceId, internalChatId, senderName);
            // Update telegramChatId
            DB.run('UPDATE clients SET telegramChatId = ?, preferredChannel = ? WHERE instanceId = ? AND chatId = ?',
                [telegramChatId, 'telegram', instanceId, internalChatId]);
            client = await DB.getClient(instanceId, internalChatId);
        }

        // Save message
        await DB.saveMessageWithChannel(instanceId, client.chatId, senderName, text, 'user', 'telegram');

        // Process through AI pipeline
        try {
            const history = await DB.getClientHistory(instanceId, client.chatId, 20);
            const instanceConfig = await DB.getInstance(instanceId);

            if (!instanceConfig.isActive) return;

            const AIService = require('./ai.service');
            const context = {
                clientName: client.senderName,
                leadStatus: client.leadStatus,
                yclientsLink: instanceConfig.yclientsLink,
                systemPrompt: instanceConfig.systemPrompt,
                salesGoal: instanceConfig.salesGoal || 'call',
                instanceConfig,
                instanceId
            };

            try {
                const RAGService = require('./rag.service');
                const rag = await RAGService.buildConversationContext(instanceId, client.chatId, text, { k: 5 });
                context.ragContext = rag.context;
                context.ragSearched = rag.searched;
                if (context.ragContext) {
                    Logger.info(`[RAG] Found Telegram context for ${client.senderName} (query: "${rag.query.substring(0, 50)}...")`);
                }
            } catch (e) {
                Logger.warn('[Telegram] RAG search failed:', e.message);
                context.ragContext = '';
            }

            const aiResponse = await AIService.getResponse(history, context);
            let replyText = '';

            if (typeof aiResponse === 'object') {
                replyText = aiResponse.reply;

                if (aiResponse.status && aiResponse.status !== client.leadStatus) {
                    try {
                        await DB.updateClientStatus(instanceId, client.chatId, aiResponse.status,
                            aiResponse.statusReasoning || 'AI auto-detection (Telegram)', 'ai');
                    } catch (e) {
                        Logger.warn(`[Telegram] Status update failed: ${e.message}`);
                    }
                }

                if (aiResponse.action === 'send_yclients' && instanceConfig.yclientsLink) {
                    replyText += `\n\n📅 Записаться: ${instanceConfig.yclientsLink}`;
                }
            } else {
                replyText = aiResponse;
            }

            if (replyText) {
                await this.sendMessage(instanceId, telegramChatId, replyText);
                await DB.saveMessageWithChannel(instanceId, client.chatId, 'Bot', replyText, 'assistant', 'telegram', aiResponse.thought || null);
            }

            // Check keyword triggers
            const SmartTriggersService = require('./smart-triggers.service');
            await SmartTriggersService.checkKeywordTriggers(instanceId, client.chatId, text);

            // Pause sequences if client replied
            const SequenceService = require('./sequence.service');
            await SequenceService.onClientReply(instanceId, client.chatId);

            // Update profile periodically
            const PersonalizationService = require('./personalization.service');
            if (await PersonalizationService.shouldUpdateProfile(instanceId, client.chatId)) {
                PersonalizationService.buildClientProfile(instanceId, client.chatId).catch(() => { });
                PersonalizationService.analyzeContactTimes(instanceId, client.chatId).catch(() => { });
            }

        } catch (e) {
            Logger.error(`[Telegram] AI processing error:`, e.message);
        }
    }

    async sendMessage(instanceId, telegramChatId, text) {
        const bot = this._bots.get(instanceId);
        if (!bot) {
            Logger.warn(`[Telegram] No bot for instance ${instanceId}`);
            return false;
        }
        try {
            await bot.sendMessage(telegramChatId, text);
            return true;
        } catch (e) {
            Logger.error(`[Telegram] sendMessage failed:`, e.message);
            return false;
        }
    }

    async restartBot(instanceId) {
        const instance = await DB.getInstance(instanceId);
        if (instance && instance.telegramBotToken) {
            await this._startBot(instance);
            return true;
        }
        return false;
    }

    isActive(instanceId) {
        return this._bots.has(instanceId);
    }
}

module.exports = new TelegramService();
