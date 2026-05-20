const Logger = require('../utils/logger');
const DB = require('./database.service');

class EmailService {
    constructor() {
        this._transporters = new Map(); // instanceId -> nodemailer transport
        this._imapTimers = new Map();
        this._nodemailer = null;
        this._Imap = null;
        this._simpleParser = null;
    }

    async start() {
        try {
            this._nodemailer = require('nodemailer');
            this._Imap = require('imap');
            const { simpleParser } = require('mailparser');
            this._simpleParser = simpleParser;
        } catch (e) {
            Logger.warn('[Email] Email dependencies not fully installed. Email integration disabled.');
            return;
        }

        const instances = await DB.getInstances();
        for (const instance of instances) {
            if (instance.emailSmtpHost && instance.emailSmtpUser && instance.isActive) {
                this._setupSmtp(instance);
            }
            if (instance.emailImapHost && instance.emailImapUser && instance.isActive) {
                this._startImapPolling(instance);
            }
        }
        Logger.info(`[Email] 📧 Email service initialized (${this._transporters.size} SMTP, ${this._imapTimers.size} IMAP)`);
    }

    _setupSmtp(instance) {
        if (!this._nodemailer) return;
        try {
            const transport = this._nodemailer.createTransport({
                host: instance.emailSmtpHost,
                port: parseInt(instance.emailSmtpPort || '587'),
                secure: parseInt(instance.emailSmtpPort || '587') === 465,
                auth: {
                    user: instance.emailSmtpUser,
                    pass: instance.emailSmtpPass
                }
            });
            this._transporters.set(instance.id, transport);
        } catch (e) {
            Logger.error(`[Email] SMTP setup failed for instance ${instance.id}:`, e.message);
        }
    }

    _startImapPolling(instance) {
        if (!this._Imap) return;
        // Poll every 60 seconds
        const timer = setInterval(() => this._checkImap(instance), 60 * 1000);
        this._imapTimers.set(instance.id, timer);
        // First check after 20s
        setTimeout(() => this._checkImap(instance), 20000);
    }

    async _checkImap(instance) {
        if (!this._Imap || !this._simpleParser) return;

        return new Promise((resolve) => {
            try {
                const imap = new this._Imap({
                    user: instance.emailImapUser,
                    password: instance.emailImapPass,
                    host: instance.emailImapHost,
                    port: parseInt(instance.emailImapPort || '993'),
                    tls: true,
                    tlsOptions: { rejectUnauthorized: false },
                    connTimeout: 10000,
                    authTimeout: 10000,
                });

                imap.once('ready', () => {
                    imap.openBox('INBOX', false, (err, box) => {
                        if (err) {
                            imap.end();
                            resolve();
                            return;
                        }

                        // Search unseen messages
                        imap.search(['UNSEEN'], (err, results) => {
                            if (err || !results || results.length === 0) {
                                imap.end();
                                resolve();
                                return;
                            }

                            const fetch = imap.fetch(results, { bodies: '', markSeen: true });
                            fetch.on('message', (msg) => {
                                msg.on('body', (stream) => {
                                    this._simpleParser(stream, async (err, parsed) => {
                                        if (err) return;
                                        await this._processIncomingEmail(instance, parsed);
                                    });
                                });
                            });
                            fetch.once('end', () => {
                                imap.end();
                                resolve();
                            });
                        });
                    });
                });

                imap.once('error', (err) => {
                    Logger.warn(`[Email] IMAP error for instance ${instance.id}: ${err.message}`);
                    resolve();
                });

                imap.once('end', () => resolve());
                imap.connect();

            } catch (e) {
                Logger.error(`[Email] IMAP check failed for instance ${instance.id}:`, e.message);
                resolve();
            }
        });
    }

    async _processIncomingEmail(instance, parsed) {
        try {
            const fromAddress = parsed.from?.value?.[0]?.address;
            const fromName = parsed.from?.value?.[0]?.name || fromAddress;
            const subject = parsed.subject || '(без темы)';
            const textContent = parsed.text || parsed.html?.replace(/<[^>]*>/g, '') || '';

            if (!fromAddress) return;

            Logger.info(`[Email] [Instance ${instance.id}] Email from ${fromName} <${fromAddress}>: ${subject}`);

            // Find or create client
            let client = await DB.getClientByEmail(instance.id, fromAddress);
            if (!client) {
                const internalChatId = `email_${fromAddress.replace(/[^a-zA-Z0-9@._-]/g, '')}`;
                client = await DB.getOrCreateClient(instance.id, internalChatId, fromName);
                DB.run('UPDATE clients SET emailAddress = ?, preferredChannel = ? WHERE instanceId = ? AND chatId = ?',
                    [fromAddress, 'email', instance.id, internalChatId]);
                client = await DB.getClient(instance.id, internalChatId);
            }

            const messageContent = subject !== '(без темы)' ? `[${subject}] ${textContent}` : textContent;
            await DB.saveMessageWithChannel(instance.id, client.chatId, fromName, messageContent.substring(0, 5000), 'user', 'email');

            // Process through AI
            const history = await DB.getClientHistory(instance.id, client.chatId, 20);
            const AIService = require('./ai.service');
            const context = {
                clientName: client.senderName,
                leadStatus: client.leadStatus,
                yclientsLink: instance.yclientsLink,
                systemPrompt: instance.systemPrompt,
                salesGoal: instance.salesGoal || 'call',
                instanceConfig: instance,
                instanceId: instance.id
            };

            try {
                const RAGService = require('./rag.service');
                const rag = await RAGService.buildConversationContext(instance.id, client.chatId, messageContent, { k: 5 });
                context.ragContext = rag.context;
                context.ragSearched = rag.searched;
                if (context.ragContext) {
                    Logger.info(`[RAG] Found Email context for ${client.senderName} (query: "${rag.query.substring(0, 50)}...")`);
                }
            } catch (e) {
                Logger.warn('[Email] RAG search failed:', e.message);
                context.ragContext = '';
            }

            const aiResponse = await AIService.getResponse(history, context);
            let replyText = typeof aiResponse === 'object' ? aiResponse.reply : aiResponse;

            if (typeof aiResponse === 'object' && aiResponse.status && aiResponse.status !== client.leadStatus) {
                try {
                    await DB.updateClientStatus(instance.id, client.chatId, aiResponse.status,
                        aiResponse.statusReasoning || 'AI auto-detection (Email)', 'ai');
                } catch (e) { /* ignore */ }
            }

            if (replyText) {
                await this.sendEmail(instance.id, fromAddress, `Re: ${subject}`, replyText);
                await DB.saveMessageWithChannel(instance.id, client.chatId, 'Bot', replyText, 'assistant', 'email',
                    typeof aiResponse === 'object' ? aiResponse.thought : null);
            }

        } catch (e) {
            Logger.error('[Email] Processing incoming email error:', e.message);
        }
    }

    async sendEmail(instanceId, to, subject, textBody) {
        const transport = this._transporters.get(instanceId);
        if (!transport) {
            Logger.warn(`[Email] No SMTP transport for instance ${instanceId}`);
            return false;
        }

        try {
            const instance = await DB.getInstance(instanceId);
            const fromName = instance.emailFromName || instance.name || 'CRM Bot';
            const fromAddress = instance.emailSmtpUser;

            await transport.sendMail({
                from: `"${fromName}" <${fromAddress}>`,
                to,
                subject,
                text: textBody,
                html: `<div style="font-family:sans-serif;font-size:14px;line-height:1.6">${textBody.replace(/\n/g, '<br>')}</div>`
            });

            Logger.info(`[Email] ✅ Sent email to ${to}: ${subject}`);
            return true;
        } catch (e) {
            Logger.error(`[Email] sendEmail failed:`, e.message);
            return false;
        }
    }

    async testSmtp(instanceId) {
        const instance = await DB.getInstance(instanceId);
        if (!instance || !instance.emailSmtpHost) {
            return { success: false, error: 'SMTP не настроен' };
        }

        this._setupSmtp(instance);
        const transport = this._transporters.get(instanceId);
        if (!transport) return { success: false, error: 'Не удалось создать SMTP транспорт' };

        try {
            await transport.verify();
            return { success: true };
        } catch (e) {
            return { success: false, error: e.message };
        }
    }

    isSmtpActive(instanceId) {
        return this._transporters.has(instanceId);
    }

    isImapActive(instanceId) {
        return this._imapTimers.has(instanceId);
    }
}

module.exports = new EmailService();
