const Logger = require('../utils/logger');
const DB = require('./database.service');
const GreenApiService = require('./green-api.service');

// Default follow-up settings (can be overridden per instance)
const DEFAULT_DELAY_HOURS = 48;
const DEFAULT_TEXT = 'Добрый день! Остались ли у вас вопросы? Буду рад помочь 😊';
const CHECK_INTERVAL_MS = 60 * 1000; // Check every minute

class FollowUpService {
    constructor() {
        this._timer = null;
        this._running = false;
    }

    /**
     * Start the background follow-up checker.
     * Call once at server startup.
     */
    start() {
        if (this._timer) return; // Already running
        Logger.info('[FollowUp] 🕐 Auto follow-up service started (checks every 60s)');
        this._timer = setInterval(() => this._check(), CHECK_INTERVAL_MS);
        // Run the first check shortly after startup
        setTimeout(() => this._check(), 5000);
    }

    stop() {
        if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
            Logger.info('[FollowUp] Stopped.');
        }
    }

    /**
     * Main check: iterate over all active instances,
     * look for leads that have been silent too long.
     */
    async _check() {
        if (this._running) return; // Prevent overlapping runs
        this._running = true;
        try {
            const instances = await DB.getInstances();
            for (const instance of instances) {
                if (!instance.isActive) continue;
                if (!instance.followUpEnabled || instance.followUpEnabled === '0' || instance.followUpEnabled === 0) continue;
                if (!instance.greenApiInstance || !instance.greenApiToken) continue;

                await this._checkInstance(instance);
            }
        } catch (e) {
            Logger.error('[FollowUp] Check error:', e.message);
        } finally {
            this._running = false;
        }
    }

    async _checkInstance(instance) {
        const delayHours = parseFloat(instance.followUpDelay || DEFAULT_DELAY_HOURS);
        const followUpText = (instance.followUpText && instance.followUpText.trim())
            ? instance.followUpText.trim()
            : DEFAULT_TEXT;

        const silentClients = await DB.getSilentClientsForFollowUp(instance.id, delayHours);

        if (silentClients.length === 0) return;

        // ──────────────────────────────────────────────────────────
        // FIX: Check GREEN-API authorization ONCE per instance,
        // not per lead. This avoids N+1 API calls on every cycle.
        // ──────────────────────────────────────────────────────────
        try {
            const stateResult = await GreenApiService.getStateInstance(
                instance.greenApiInstance, instance.greenApiToken, instance.greenApiUrl
            );
            if (!stateResult.success || stateResult.data?.stateInstance !== 'authorized') {
                Logger.warn(`[FollowUp] Instance ${instance.id} WhatsApp not authorized (${stateResult.data?.stateInstance || 'unknown'}), skipping all follow-ups`);
                return;
            }
        } catch (e) {
            Logger.warn(`[FollowUp] Instance ${instance.id} — could not verify WhatsApp state: ${e.message}. Skipping.`);
            return;
        }

        Logger.info(`[FollowUp] Instance ${instance.id} (${instance.name}): ${silentClients.length} silent lead(s) need follow-up`);

        for (const client of silentClients) {
            await this._sendFollowUp(instance, client, followUpText);
        }
    }

    async _sendFollowUp(instance, client, text) {
        try {
            const result = await GreenApiService.sendMessage(
                instance.greenApiInstance,
                instance.greenApiToken,
                instance.greenApiUrl,
                client.chatId,
                text
            );

            if (result.success) {
                // Save follow-up message to DB (using saveMessage to update lastMessage and lastMessageTime)
                await DB.saveMessage(instance.id, client.chatId, 'Bot', text, 'assistant');

                // Mark the last inserted message as 'followup' type using a targeted query
                // (avoids last_insert_rowid() race in concurrent environments)
                DB.run(
                    `UPDATE messages SET messageType = 'followup' WHERE instanceId = ? AND chatId = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1`,
                    [instance.id, client.chatId]
                );

                // ──────────────────────────────────────────────────────
                // FIX: Use markFollowUpSent() to set followUpSentAt.
                // The followUpSentAt is reset to NULL when the lead changes
                // status (via updateClientStatus), allowing a new
                // follow-up if the client goes silent again.
                // ──────────────────────────────────────────────────────
                await DB.markFollowUpSent(instance.id, client.chatId);

                Logger.info(`[FollowUp] ✅ Sent follow-up to ${client.senderName} (${client.chatId}) via instance ${instance.id}`);
            } else {
                Logger.warn(`[FollowUp] ❌ Failed to send to ${client.chatId}: ${result.error}`);
            }
        } catch (e) {
            Logger.error(`[FollowUp] Error sending to ${client.chatId}:`, e.message);
        }
    }
}

module.exports = new FollowUpService();
