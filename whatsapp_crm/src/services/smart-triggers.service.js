const Logger = require('../utils/logger');
const DB = require('./database.service');

class SmartTriggersService {
    constructor() {
        this._timer = null;
        this._running = false;
        this._channelRouter = null;
        this._personalization = null;
    }

    start() {
        if (this._timer) return;
        // Lazy-load to avoid circular deps
        this._channelRouter = require('./channel-router.service');
        this._personalization = require('./personalization.service');
        Logger.info('[SmartTriggers] 🎯 Smart triggers service started (checks every 30s)');
        this._timer = setInterval(() => this._check(), 30 * 1000);
        setTimeout(() => this._check(), 10000);
    }

    stop() {
        if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
        }
    }

    async _check() {
        if (this._running) return;
        this._running = true;
        try {
            const instances = await DB.getInstances();
            for (const instance of instances) {
                if (!instance.isActive || !instance.smartTriggersEnabled) continue;
                await this._checkInstance(instance);
            }
        } catch (e) {
            Logger.error('[SmartTriggers] Check error:', e.message);
        } finally {
            this._running = false;
        }
    }

    async _checkInstance(instance) {
        const triggers = await DB.getActiveTriggers(instance.id);
        if (triggers.length === 0) return;

        for (const trigger of triggers) {
            try {
                await this._processTrigger(instance, trigger);
            } catch (e) {
                Logger.error(`[SmartTriggers] Error processing trigger ${trigger.id}:`, e.message);
            }
        }
    }

    async _processTrigger(instance, trigger) {
        const conditions = typeof trigger.conditions === 'string' ? JSON.parse(trigger.conditions) : trigger.conditions;
        const actionData = typeof trigger.actionData === 'string' ? JSON.parse(trigger.actionData) : trigger.actionData;

        switch (trigger.triggerType) {
            case 'silence':
                await this._checkSilenceTrigger(instance, trigger, conditions, actionData);
                break;
            case 'status_change':
                await this._checkStatusChangeTrigger(instance, trigger, conditions, actionData);
                break;
            case 'keyword':
                // Keyword triggers are checked synchronously in whatsapp pipeline
                break;
            case 'time_based':
                await this._checkTimeBasedTrigger(instance, trigger, conditions, actionData);
                break;
            case 'new_lead':
                await this._checkNewLeadTrigger(instance, trigger, conditions, actionData);
                break;
            case 'sentiment':
                await this._checkSentimentTrigger(instance, trigger, conditions, actionData);
                break;
        }
    }

    async _checkSilenceTrigger(instance, trigger, conditions, actionData) {
        const silenceHours = conditions.silenceHours || 24;
        const statuses = conditions.statuses || null;

        const clients = await DB.getClientsForTrigger(instance.id, statuses);
        for (const client of clients) {
            if (!client.lastMessageTime) continue;
            const hoursSilent = (Date.now() - new Date(client.lastMessageTime).getTime()) / (1000 * 60 * 60);
            if (hoursSilent >= silenceHours) {
                await this._executeAction(instance, client, trigger, actionData);
            }
        }
    }

    async _checkStatusChangeTrigger(instance, trigger, conditions, actionData) {
        const targetStatus = conditions.targetStatus;
        if (!targetStatus) return;

        const recentChanges = await DB.getRecentStatusChanges(instance.id, 1);
        for (const change of recentChanges) {
            if (change.toStatus === targetStatus) {
                const client = await DB.getClient(instance.id, change.chatId);
                if (client) {
                    await this._executeAction(instance, client, trigger, actionData);
                }
            }
        }
    }

    async _checkTimeBasedTrigger(instance, trigger, conditions, actionData) {
        const targetHour = conditions.hour;
        const targetDays = conditions.days || [0, 1, 2, 3, 4, 5, 6];
        const statuses = conditions.statuses || null;

        const now = new Date();
        if (!targetDays.includes(now.getDay())) return;
        if (now.getHours() !== targetHour) return;
        if (now.getMinutes() > 1) return; // only fire within first minute of the hour

        const clients = await DB.getClientsForTrigger(instance.id, statuses);
        for (const client of clients) {
            await this._executeAction(instance, client, trigger, actionData);
        }
    }

    async _checkNewLeadTrigger(instance, trigger, conditions, actionData) {
        const clients = await DB.getClientsForTrigger(instance.id, ['new']);
        for (const client of clients) {
            if (!client.createdAt) continue;
            const minutesAgo = (Date.now() - new Date(client.createdAt).getTime()) / (1000 * 60);
            if (minutesAgo <= 1) {
                await this._executeAction(instance, client, trigger, actionData);
            }
        }
    }

    async _checkSentimentTrigger(instance, trigger, conditions, actionData) {
        const threshold = conditions.threshold || 0.3;
        const clients = await DB.getClientsForTrigger(instance.id, conditions.statuses || null);

        for (const client of clients) {
            const profile = await DB.getClientProfile(instance.id, client.chatId);
            if (profile && profile.sentimentScore < threshold) {
                await this._executeAction(instance, client, trigger, actionData);
            }
        }
    }

    async _executeAction(instance, client, trigger, actionData) {
        // Check cooldown
        if (trigger.cooldownMinutes > 0) {
            const lastExec = await DB.getLastTriggerExecution(instance.id, client.chatId, trigger.id);
            if (lastExec) {
                const minutesSince = (Date.now() - new Date(lastExec.createdAt).getTime()) / (1000 * 60);
                if (minutesSince < trigger.cooldownMinutes) return;
            }
        }

        // Check max executions
        if (trigger.maxExecutions > 0) {
            const execCount = await DB.getTriggerExecutionCount(instance.id, client.chatId, trigger.id);
            if (execCount >= trigger.maxExecutions) return;
        }

        Logger.info(`[SmartTriggers] 🎯 Firing trigger "${trigger.name}" for ${client.senderName} (${client.chatId})`);

        try {
            switch (trigger.actionType) {
                case 'send_message':
                    if (actionData.message && this._channelRouter) {
                        let msg = actionData.message;
                        msg = msg.replace('{clientName}', client.senderName || '');
                        await this._channelRouter.sendMessage(instance.id, client.chatId, msg);
                    }
                    break;

                case 'change_status':
                    if (actionData.status) {
                        await DB.updateClientStatus(instance.id, client.chatId, actionData.status, `Trigger: ${trigger.name}`, 'trigger');
                    }
                    break;

                case 'notify_manager':
                    try {
                        const PushService = require('./push.service');
                        await PushService.sendToAll(instance.id, {
                            type: 'trigger',
                            title: `🎯 ${trigger.name}`,
                            body: `Клиент: ${client.senderName} (${client.chatId.replace('@c.us', '')})`,
                        });
                    } catch (e) {
                        Logger.warn('[SmartTriggers] Push notification failed:', e.message);
                    }
                    break;

                case 'start_sequence':
                    if (actionData.sequenceId) {
                        await DB.assignClientToSequence(instance.id, client.chatId, actionData.sequenceId);
                    }
                    break;

                case 'send_offer':
                    if (this._personalization) {
                        const offer = await this._personalization.generatePersonalizedOffer(instance.id, client.chatId);
                        if (offer && offer.offerText && this._channelRouter) {
                            await this._channelRouter.sendMessage(instance.id, client.chatId, offer.offerText);
                        }
                    }
                    break;
            }

            // Log execution
            await DB.logTriggerExecution(instance.id, client.chatId, trigger.id, trigger.triggerType, trigger.actionType, {
                clientName: client.senderName,
                actionData
            });

        } catch (e) {
            Logger.error(`[SmartTriggers] Action execution error for trigger ${trigger.id}:`, e.message);
        }
    }

    // Called synchronously from whatsapp/telegram pipeline for keyword triggers
    async checkKeywordTriggers(instanceId, chatId, messageText) {
        try {
            const triggers = await DB.getActiveTriggers(instanceId);
            const keywordTriggers = triggers.filter(t => t.triggerType === 'keyword');

            for (const trigger of keywordTriggers) {
                const conditions = typeof trigger.conditions === 'string' ? JSON.parse(trigger.conditions) : trigger.conditions;
                const keywords = conditions.keywords || [];
                const lowerText = messageText.toLowerCase();

                const matched = keywords.some(kw => lowerText.includes(kw.toLowerCase()));
                if (matched) {
                    const client = await DB.getClient(instanceId, chatId);
                    if (client) {
                        const instance = await DB.getInstance(instanceId);
                        const actionData = typeof trigger.actionData === 'string' ? JSON.parse(trigger.actionData) : trigger.actionData;
                        await this._executeAction(instance, client, trigger, actionData);
                    }
                }
            }
        } catch (e) {
            Logger.error('[SmartTriggers] checkKeywordTriggers error:', e.message);
        }
    }
}

module.exports = new SmartTriggersService();
