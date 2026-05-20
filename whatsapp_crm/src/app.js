const express = require('express');
const cors = require('cors');
const path = require('path');
const apiRoutes = require('./routes/api.routes');
const DB = require('./services/database.service');
const PushService = require('./services/push.service');
const FollowUpService = require('./services/followup.service');
const SmartTriggersService = require('./services/smart-triggers.service');
const SequenceService = require('./services/sequence.service');
const TelegramService = require('./services/telegram.service');
const EmailService = require('./services/email.service');
const VkService = require('./services/vk.service');
const MaxService = require('./services/max.service');
const Logger = require('./utils/logger');


class App {
    constructor() {
        this.app = express();
        this.startTime = Date.now();
        this.middlewares();
        this.routes();
    }

    middlewares() {
        this.app.set('trust proxy', true); // Correct req.protocol behind reverse proxy
        this.app.use(cors());
        this.app.use(express.json());

        // Request logging middleware - log every incoming request
        this.app.use((req, res, next) => {
            const bodySize = req.body ? JSON.stringify(req.body).length : 0;
            Logger.info(`[HTTP] ${req.method} ${req.originalUrl} (body: ${bodySize} bytes, ip: ${req.ip})`);
            next();
        });

        // Serve static files from React app
        this.app.use(express.static(path.join(__dirname, '../frontend/dist')));
    }

    routes() {
        // API Routes
        this.app.use('/api', apiRoutes);

        // Catch-all handler for React Routing (must be last)
        this.app.get('*', (req, res) => {
            res.sendFile(path.join(__dirname, '../frontend/dist/index.html'));
        });
    }

    async start(port = 3000) {
        // Initialize database BEFORE starting server
        try {
            await DB.init();
            // Initialize Push Service VAPID keys
            PushService.init();
            // Start per-instance follow-up service
            FollowUpService.start();
            // Start new services
            SmartTriggersService.start();
            SequenceService.start();
            TelegramService.start().catch(e => Logger.warn('[App] Telegram start error:', e.message));
            EmailService.start().catch(e => Logger.warn('[App] Email start error:', e.message));
            VkService.start().catch(e => Logger.warn('[App] VK start error:', e.message));
            MaxService.start().catch(e => Logger.warn('[App] MAX start error:', e.message));
        } catch (err) {
            Logger.error('Не удалось инициализировать БД:', err);
            process.exit(1);
        }

        this.app.listen(port, () => {
            Logger.success(`🚀 Сервер запущен на порту ${port}`);
            Logger.info(`Админ панель: http://localhost:${port}`);
            Logger.info(`Webhook URL: http://localhost:${port}/api/webhook`);
        });
    }
}

module.exports = new App();
