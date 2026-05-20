const Logger = require('../utils/logger');
const DB = require('./database.service');
const GreenApiService = require('./green-api.service');

class ChannelRouterService {

    async sendMessage(instanceId, chatId, text, channel = null) {
        try {
            const client = await DB.getClient(instanceId, chatId);
            const effectiveChannel = channel || (client ? client.preferredChannel : null) || 'whatsapp';

            switch (effectiveChannel) {
                case 'whatsapp':
                    return await this._sendWhatsApp(instanceId, chatId, text);
                case 'telegram':
                    return await this._sendTelegram(instanceId, client, text);
                case 'email':
                    return await this._sendEmail(instanceId, client, text);
                case 'vk':
                    return await this._sendVk(instanceId, client, text);
                case 'max':
                    return await this._sendMax(instanceId, client, text);
                default:
                    return await this._sendWhatsApp(instanceId, chatId, text);
            }
        } catch (e) {
            Logger.error(`[ChannelRouter] sendMessage error:`, e.message);
            return false;
        }
    }

    async _sendWhatsApp(instanceId, chatId, text) {
        const instance = await DB.getInstance(instanceId);
        if (!instance || !instance.greenApiInstance || !instance.greenApiToken) {
            Logger.warn(`[ChannelRouter] WhatsApp not configured for instance ${instanceId}`);
            return false;
        }

        const result = await GreenApiService.sendMessage(
            instance.greenApiInstance,
            instance.greenApiToken,
            instance.greenApiUrl,
            chatId,
            text
        );

        if (result.success) {
            await DB.saveMessageWithChannel(instanceId, chatId, 'Bot', text, 'assistant', 'whatsapp');
        }
        return result.success;
    }

    async _sendTelegram(instanceId, client, text) {
        if (!client || !client.telegramChatId) {
            Logger.warn(`[ChannelRouter] No Telegram chatId for client`);
            return false;
        }

        const TelegramService = require('./telegram.service');
        const success = await TelegramService.sendMessage(instanceId, client.telegramChatId, text);
        if (success) {
            await DB.saveMessageWithChannel(instanceId, client.chatId, 'Bot', text, 'assistant', 'telegram');
        }
        return success;
    }

    async _sendEmail(instanceId, client, text) {
        if (!client || !client.emailAddress) {
            Logger.warn(`[ChannelRouter] No email address for client`);
            return false;
        }

        const EmailService = require('./email.service');
        const success = await EmailService.sendEmail(instanceId, client.emailAddress, 'Сообщение от менеджера', text);
        if (success) {
            await DB.saveMessageWithChannel(instanceId, client.chatId, 'Bot', text, 'assistant', 'email');
        }
        return success;
    }

    async _sendVk(instanceId, client, text) {
        if (!client || !client.vkPeerId) {
            Logger.warn(`[ChannelRouter] No VK peerId for client`);
            return false;
        }

        const VkService = require('./vk.service');
        const success = await VkService.sendMessage(instanceId, client.vkPeerId, text);
        if (success) {
            await DB.saveMessageWithChannel(instanceId, client.chatId, 'Bot', text, 'assistant', 'vk');
        }
        return success;
    }

    async _sendMax(instanceId, client, text) {
        if (!client || (!client.maxChatId && !client.maxUserId)) {
            Logger.warn(`[ChannelRouter] No MAX chatId/userId for client`);
            return false;
        }

        const MaxService = require('./max.service');
        const success = await MaxService.sendMessage(instanceId, client.maxChatId, client.maxUserId, text);
        if (success) {
            await DB.saveMessageWithChannel(instanceId, client.chatId, 'Bot', text, 'assistant', 'max');
        }
        return success;
    }

    async getPreferredChannel(instanceId, chatId) {
        const messages = await DB.all(
            'SELECT channel, COUNT(*) as cnt FROM messages WHERE instanceId = ? AND chatId = ? AND channel IS NOT NULL GROUP BY channel ORDER BY cnt DESC LIMIT 1',
            [instanceId, chatId]
        );

        if (messages && messages.length > 0) {
            const preferred = messages[0].channel;
            await DB.updateClientChannel(instanceId, chatId, preferred);
            return preferred;
        }
        return 'whatsapp';
    }

    async getChannelStatus(instanceId) {
        const instance = await DB.getInstance(instanceId);
        if (!instance) return { whatsapp: false, telegram: false, email: false, vk: false, max: false };

        const TelegramService = require('./telegram.service');
        const EmailService = require('./email.service');
        const VkService = require('./vk.service');
        const MaxService = require('./max.service');

        return {
            whatsapp: !!(instance.greenApiInstance && instance.greenApiToken),
            telegram: TelegramService.isActive(instanceId),
            email: EmailService.isSmtpActive(instanceId),
            vk: VkService.isActive(instanceId),
            max: MaxService.isActive(instanceId),
            telegramBotUsername: instance.telegramBotUsername || null,
            emailAddress: instance.emailSmtpUser || null,
            vkGroupName: instance.vkGroupName || null,
            maxBotName: instance.maxBotName || null,
            maxBotUsername: instance.maxBotUsername || null
        };
    }
}

module.exports = new ChannelRouterService();
