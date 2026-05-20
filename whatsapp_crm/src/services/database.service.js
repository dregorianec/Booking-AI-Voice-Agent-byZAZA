const Database = require('better-sqlite3');
const path = require('path');
const Logger = require('../utils/logger');
const { VALID_STATUSES } = require('../utils/constants');
const { normalizeSearchText } = require('../utils/rag-normalizer');

const DB_PATH = process.env.CRM_DB_PATH || path.join(__dirname, '../../crm_v2.db');
const DEFAULT_AI_PROVIDER = 'yandex';
const DEFAULT_CHAT_MODEL = 'gpt-oss-120b';

class DatabaseService {
    constructor() {
        this.db = null;
    }

    async init() {
        try {
            this.db = new Database(DB_PATH);
            this.db.pragma('journal_mode = WAL');
            this.db.pragma('foreign_keys = ON');
            
            // Load sqlite-vec extension for vector similarity search
            try {
                const sqliteVec = require('sqlite-vec');
                sqliteVec.load(this.db);
                Logger.success('sqlite-vec extension loaded successfully');
            } catch (vecError) {
                Logger.warn('sqlite-vec not available, vector search will be disabled:', vecError.message);
            }
            
            this.createTables();
            this.ensureColumns();
            this.migrateAiProviderDefaults();
            this.migrateRagSchema(); // New migration for RAG vectors
            Logger.success('БД инициализирована успешно');
        } catch (err) {
            Logger.error('Ошибка подключения к БД:', err);
            throw err;
        }
    }

    run(sql, params = []) {
        return this.db.prepare(sql).run(...params);
    }

    get(sql, params = []) {
        return this.db.prepare(sql).get(...params);
    }

    all(sql, params = []) {
        return this.db.prepare(sql).all(...params) || [];
    }

    backfillChunkSearchText() {
        try {
            const rows = this.all(`
                SELECT id, text
                FROM kb_chunks
                WHERE searchText IS NULL OR TRIM(searchText) = ''
            `);

            if (rows.length === 0) return 0;

            const stmt = this.db.prepare('UPDATE kb_chunks SET searchText = ? WHERE id = ?');
            const transaction = this.db.transaction((chunks) => {
                for (const chunk of chunks) {
                    stmt.run(normalizeSearchText(chunk.text), chunk.id);
                }
            });

            transaction(rows);
            Logger.info(`Backfilled searchText for ${rows.length} kb chunk(s)`);
            return rows.length;
        } catch (error) {
            Logger.warn('Failed to backfill searchText:', error.message);
            return 0;
        }
    }

    ensureChunkSearchIndex() {
        try {
            const existing = this.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='kb_chunks_fts'");
            const needsRecreate = !existing || !existing.sql || !existing.sql.includes('searchText');

            this._dropChunkSearchTriggers();

            if (needsRecreate) {
                this.db.exec('DROP TABLE IF EXISTS kb_chunks_fts');
            }

            this.db.exec(`
                CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
                    searchText,
                    tokenize='unicode61 remove_diacritics 0'
                )
            `);

            this.db.exec(`
                CREATE TRIGGER IF NOT EXISTS kb_chunks_ai AFTER INSERT ON kb_chunks BEGIN
                    INSERT INTO kb_chunks_fts(rowid, searchText)
                    VALUES (new.id, COALESCE(new.searchText, ''));
                END
            `);
            this.db.exec(`
                CREATE TRIGGER IF NOT EXISTS kb_chunks_ad AFTER DELETE ON kb_chunks BEGIN
                    DELETE FROM kb_chunks_fts WHERE rowid = old.id;
                END
            `);
            this.db.exec(`
                CREATE TRIGGER IF NOT EXISTS kb_chunks_au AFTER UPDATE ON kb_chunks BEGIN
                    DELETE FROM kb_chunks_fts WHERE rowid = old.id;
                    INSERT INTO kb_chunks_fts(rowid, searchText)
                    VALUES (new.id, COALESCE(new.searchText, ''));
                END
            `);

            this.rebuildChunkSearchIndex();
            Logger.success('kb_chunks_fts search index verified');
            return true;
        } catch (error) {
            Logger.warn('FTS5 migration:', error.message);
            return false;
        }
    }

    rebuildChunkSearchIndex() {
        try {
            this.db.exec('DELETE FROM kb_chunks_fts');
            const rows = this.all('SELECT id, searchText FROM kb_chunks ORDER BY id ASC');
            if (rows.length > 0) {
                const stmt = this.db.prepare('INSERT INTO kb_chunks_fts(rowid, searchText) VALUES (?, ?)');
                const transaction = this.db.transaction((chunks) => {
                    for (const chunk of chunks) {
                        stmt.run(chunk.id, chunk.searchText || '');
                    }
                });
                transaction(rows);
            }
            return true;
        } catch (error) {
            Logger.warn('Failed to rebuild kb_chunks_fts:', error.message);
            return false;
        }
    }

    _dropChunkSearchTriggers() {
        const triggerNames = ['kb_chunks_ai', 'kb_chunks_ad', 'kb_chunks_au'];
        for (const triggerName of triggerNames) {
            try {
                this.db.exec(`DROP TRIGGER IF EXISTS ${triggerName}`);
            } catch (error) {
                Logger.warn(`Failed to drop trigger ${triggerName}:`, error.message);
            }
        }
    }

    getVectorTableDimensions() {
        try {
            const existing = this.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='kb_chunks_vec'");
            const match = existing?.sql?.match(/float\[(\d+)\]/);
            return match ? parseInt(match[1], 10) : 0;
        } catch (error) {
            return 0;
        }
    }

    createTables() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS instances (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                greenApiInstance TEXT,
                greenApiToken TEXT,
                greenApiUrl TEXT DEFAULT 'https://api.green-api.com',

                aiProvider TEXT DEFAULT 'yandex',
                yandexGptKey TEXT,
                yandexGptFolderId TEXT,
                yandexGptModelUri TEXT,
                aiTemperature TEXT DEFAULT '0.3',
                aiResponseFormat TEXT DEFAULT 'text',
                
                systemPrompt TEXT,
                
                yclientsLink TEXT,
                yclientsCompanyId TEXT,
                yclientsFormId TEXT,
                
                crmIntegration TEXT DEFAULT 'none',
                amoCrmDomain TEXT,
                amoCrmAccessToken TEXT,
                bitrix24WebhookUrl TEXT,
                
                followUpEnabled INTEGER DEFAULT 0,
                followUpDelay TEXT DEFAULT '48',
                followUpText TEXT DEFAULT 'Добрый день! Остались ли у вас вопросы? Буду рад помочь 😊',
                
                isActive INTEGER DEFAULT 1,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                updatedAt TEXT DEFAULT CURRENT_TIMESTAMP
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS clients (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                chatId TEXT NOT NULL,
                senderName TEXT NOT NULL,
                leadStatus TEXT DEFAULT 'new',
                lastMessage TEXT,
                lastMessageTime TEXT,
                crmContactId TEXT,
                crmLeadId TEXT,
                tags TEXT DEFAULT '[]',
                lastStatusChangeAt TEXT DEFAULT CURRENT_TIMESTAMP,
                followUpSentAt TEXT,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                updatedAt TEXT DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(instanceId, chatId),
                FOREIGN KEY(instanceId) REFERENCES instances(id)
            )
        `);

        // Index for faster queries
        try {
            this.db.exec('CREATE INDEX IF NOT EXISTS idx_clients_instance_updated ON clients(instanceId, updatedAt DESC)');
        } catch (e) { /* ignore if exists */ }

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                chatId TEXT NOT NULL,
                senderName TEXT NOT NULL,
                messageType TEXT,
                content TEXT,
                role TEXT,
                aiThought TEXT,
                timestamp TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(instanceId) REFERENCES instances(id)
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS lead_status_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                chatId TEXT NOT NULL,
                fromStatus TEXT,
                toStatus TEXT NOT NULL,
                reason TEXT,
                changedBy TEXT DEFAULT 'ai',
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(instanceId) REFERENCES instances(id)
            )
        `);

        // Quick reply templates
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS templates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                label TEXT NOT NULL,
                text TEXT NOT NULL,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(instanceId) REFERENCES instances(id)
            )
        `);

        // Web Push subscriptions
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER,
                endpoint TEXT NOT NULL UNIQUE,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // --- NEW TABLES: Personalization + Triggers + Sequences + Channels ---

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS client_profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                chatId TEXT NOT NULL,
                needs TEXT,
                budget TEXT,
                objections TEXT,
                interests TEXT DEFAULT '[]',
                communicationStyle TEXT DEFAULT 'casual',
                decisionSpeed TEXT DEFAULT 'medium',
                preferredChannel TEXT DEFAULT 'whatsapp',
                language TEXT DEFAULT 'ru',
                timezone TEXT,
                sentimentScore REAL DEFAULT 0.5,
                conversionProbability REAL DEFAULT 0,
                lastProfileUpdate TEXT,
                rawProfileJson TEXT,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                updatedAt TEXT DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(instanceId, chatId),
                FOREIGN KEY(instanceId) REFERENCES instances(id)
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS optimal_contact_times (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                chatId TEXT NOT NULL,
                dayOfWeek INTEGER NOT NULL,
                hourSlot INTEGER NOT NULL,
                responseCount INTEGER DEFAULT 0,
                avgResponseTimeSec REAL DEFAULT 0,
                UNIQUE(instanceId, chatId, dayOfWeek, hourSlot),
                FOREIGN KEY(instanceId) REFERENCES instances(id)
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS smart_triggers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                name TEXT NOT NULL,
                isActive INTEGER DEFAULT 1,
                triggerType TEXT NOT NULL,
                conditions TEXT DEFAULT '{}',
                actionType TEXT NOT NULL,
                actionData TEXT DEFAULT '{}',
                priority INTEGER DEFAULT 0,
                maxExecutions INTEGER DEFAULT 0,
                cooldownMinutes INTEGER DEFAULT 60,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                updatedAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(instanceId) REFERENCES instances(id)
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS trigger_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                chatId TEXT NOT NULL,
                triggerId INTEGER NOT NULL,
                triggerType TEXT,
                actionType TEXT,
                details TEXT DEFAULT '{}',
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(instanceId) REFERENCES instances(id),
                FOREIGN KEY(triggerId) REFERENCES smart_triggers(id)
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS message_sequences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                name TEXT NOT NULL,
                description TEXT,
                targetSegment TEXT DEFAULT '{}',
                isActive INTEGER DEFAULT 1,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                updatedAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(instanceId) REFERENCES instances(id)
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS sequence_steps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sequenceId INTEGER NOT NULL,
                stepOrder INTEGER NOT NULL,
                delayMinutes INTEGER DEFAULT 60,
                messageTemplate TEXT NOT NULL,
                useAiPersonalization INTEGER DEFAULT 0,
                channelOverride TEXT,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(sequenceId) REFERENCES message_sequences(id) ON DELETE CASCADE
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS client_sequences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                chatId TEXT NOT NULL,
                sequenceId INTEGER NOT NULL,
                currentStep INTEGER DEFAULT 0,
                status TEXT DEFAULT 'active',
                nextStepAt TEXT,
                startedAt TEXT DEFAULT CURRENT_TIMESTAMP,
                completedAt TEXT,
                FOREIGN KEY(instanceId) REFERENCES instances(id),
                FOREIGN KEY(sequenceId) REFERENCES message_sequences(id)
            )
        `);

        try {
            this.db.exec('CREATE INDEX IF NOT EXISTS idx_trigger_log_instance ON trigger_log(instanceId, createdAt DESC)');
            this.db.exec('CREATE INDEX IF NOT EXISTS idx_trigger_log_chat ON trigger_log(instanceId, chatId, triggerId)');
            this.db.exec('CREATE INDEX IF NOT EXISTS idx_client_sequences_active ON client_sequences(status, nextStepAt)');
        } catch (e) { /* ignore if exists */ }

        // ==========================================
        // CREATE KNOWLEDGE BASE TABLES (RAG)
        // ==========================================
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS knowledge_base (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                filename TEXT NOT NULL,
                originalName TEXT NOT NULL,
                contentHash TEXT,
                mimeType TEXT,
                fileSize INTEGER,
                chunkCount INTEGER DEFAULT 0,
                hasEmbeddings INTEGER DEFAULT 0,
                version INTEGER DEFAULT 1,
                isCurrent INTEGER DEFAULT 1,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (instanceId) REFERENCES instances (id) ON DELETE CASCADE
            )
        `);

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS kb_chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kbId INTEGER NOT NULL,
                chunkIndex INTEGER NOT NULL,
                text TEXT NOT NULL,
                searchText TEXT,
                section TEXT,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (kbId) REFERENCES knowledge_base (id) ON DELETE CASCADE
            )
        `);

        const config = require('../config');
        const EMBEDDING_DIM = config.embeddings.dimensions || 0;

        if (EMBEDDING_DIM > 0) {
            try {
                this.db.exec(`
                    CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_vec USING vec0(
                        instanceId INTEGER PARTITION KEY,
                        embedding float[${EMBEDDING_DIM}],
                        +chunkId INTEGER,
                        +kbId INTEGER,
                        +originalName TEXT
                    )
                `);
                Logger.success(`kb_chunks_vec virtual table created/verified (float[${EMBEDDING_DIM}], PARTITION KEY=instanceId)`);
            } catch (vecError) {
                Logger.warn('Could not create vec0 table (sqlite-vec may not be loaded):', vecError.message);
            }
        } else {
            Logger.info('EMBEDDINGS_DIMENSIONS not set, vec table will be created after auto-detect');
            try {
                const existing = this.get("SELECT name FROM sqlite_master WHERE type='table' AND name='kb_chunks_vec'");
                if (!existing) {
                    Logger.info('No kb_chunks_vec table exists yet, will be created on first embedding init');
                }
            } catch (e) {}
        }

        this.db.exec(`
            CREATE TABLE IF NOT EXISTS rag_search_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                instanceId INTEGER NOT NULL,
                query TEXT NOT NULL,
                searchType TEXT,
                resultsCount INTEGER,
                topScore REAL,
                avgScore REAL,
                responseTimeMs INTEGER,
                wasUsedByAI INTEGER DEFAULT 0,
                clientFeedback TEXT,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP
            )
        `);

        try {
            this.db.exec('CREATE INDEX IF NOT EXISTS idx_rag_search_log_instance ON rag_search_log(instanceId, createdAt DESC)');
        } catch (e) { }

        // ==========================================
        // CREATE PAYMENTS TABLE
        // ==========================================
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS payments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                paymentId TEXT NOT NULL UNIQUE,
                instanceId INTEGER NOT NULL,
                chatId TEXT NOT NULL,
                amount REAL NOT NULL,
                status TEXT DEFAULT 'pending',
                description TEXT,
                createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (instanceId) REFERENCES instances (id) ON DELETE CASCADE
            )
        `);
    }

    ensureColumns() {
        const instanceCols = [
            { name: 'greenApiUrl', type: "TEXT DEFAULT 'https://api.green-api.com'" },
            { name: 'aiProvider', type: "TEXT DEFAULT 'yandex'" },
            { name: 'yandexGptKey', type: 'TEXT' },
            { name: 'yandexGptFolderId', type: 'TEXT' },
            { name: 'yandexGptModelUri', type: 'TEXT' },
            { name: 'aiTemperature', type: "TEXT DEFAULT '0.3'" },
            { name: 'aiResponseFormat', type: "TEXT DEFAULT 'text'" },
            { name: 'systemPrompt', type: 'TEXT' },
            { name: 'crmIntegration', type: "TEXT DEFAULT 'none'" },
            { name: 'amoCrmDomain', type: 'TEXT' },
            { name: 'amoCrmAccessToken', type: 'TEXT' },
            { name: 'bitrix24WebhookUrl', type: 'TEXT' },
            { name: 'yookassaShopId', type: 'TEXT' },
            { name: 'yookassaSecretKey', type: 'TEXT' },
            { name: 'salesGoal', type: "TEXT DEFAULT 'call'" },
        ];

        for (const col of instanceCols) {
            try {
                this.db.exec(`ALTER TABLE instances ADD COLUMN ${col.name} ${col.type}`);
            } catch (e) { /* column already exists, ignore */ }
        }

        // Ensure aiThought column on messages table (for existing DBs)
        try {
            this.db.exec('ALTER TABLE messages ADD COLUMN aiThought TEXT');
        } catch (e) { /* column already exists, ignore */ }

        // Ensure follow-up columns on instances table
        const followUpCols = [
            { name: 'followUpEnabled', type: 'INTEGER DEFAULT 0' },
            { name: 'followUpDelay', type: "TEXT DEFAULT '48'" },
            { name: 'followUpText', type: "TEXT DEFAULT 'Добрый день! Остались ли у вас вопросы? Буду рад помочь 😊'" },
        ];
        for (const col of followUpCols) {
            try {
                this.db.exec(`ALTER TABLE instances ADD COLUMN ${col.name} ${col.type}`);
            } catch (e) { /* column already exists, ignore */ }
        }

        // Ensure new client columns
        const clientCols = [
            { name: 'tags', type: "TEXT DEFAULT '[]'" },
            { name: 'lastStatusChangeAt', type: 'TEXT' },
            { name: 'followUpSentAt', type: 'TEXT' },
            { name: 'preferredChannel', type: "TEXT DEFAULT 'whatsapp'" },
            { name: 'detectedLanguage', type: "TEXT DEFAULT 'ru'" },
            { name: 'telegramChatId', type: 'TEXT' },
            { name: 'emailAddress', type: 'TEXT' },
        ];
        for (const col of clientCols) {
            try {
                this.db.exec(`ALTER TABLE clients ADD COLUMN ${col.name} ${col.type}`);
            } catch (e) { /* column already exists, ignore */ }
        }

        // Ensure new instance columns for omnichannel + personalization
        const omnichannelCols = [
            { name: 'telegramBotToken', type: 'TEXT' },
            { name: 'telegramBotUsername', type: 'TEXT' },
            { name: 'emailSmtpHost', type: 'TEXT' },
            { name: 'emailSmtpPort', type: "TEXT DEFAULT '587'" },
            { name: 'emailSmtpUser', type: 'TEXT' },
            { name: 'emailSmtpPass', type: 'TEXT' },
            { name: 'emailImapHost', type: 'TEXT' },
            { name: 'emailImapPort', type: "TEXT DEFAULT '993'" },
            { name: 'emailImapUser', type: 'TEXT' },
            { name: 'emailImapPass', type: 'TEXT' },
            { name: 'emailFromName', type: 'TEXT' },
            { name: 'defaultLanguage', type: "TEXT DEFAULT 'ru'" },
            { name: 'autoTranslate', type: 'INTEGER DEFAULT 0' },
            { name: 'dynamicPricingEnabled', type: 'INTEGER DEFAULT 0' },
            { name: 'dynamicPricingRules', type: 'TEXT' },
            { name: 'smartTriggersEnabled', type: 'INTEGER DEFAULT 0' },
            { name: 'vkGroupToken', type: 'TEXT' },
            { name: 'vkGroupId', type: 'TEXT' },
            { name: 'vkGroupName', type: 'TEXT' },
            { name: 'maxBotToken', type: 'TEXT' },
            { name: 'maxBotName', type: 'TEXT' },
            { name: 'maxBotUsername', type: 'TEXT' },
        ];
        for (const col of omnichannelCols) {
            try {
                this.db.exec(`ALTER TABLE instances ADD COLUMN ${col.name} ${col.type}`);
            } catch (e) { /* column already exists, ignore */ }
        }

        // Ensure VK/MAX columns on clients table
        const vkMaxClientCols = [
            { name: 'vkUserId', type: 'TEXT' },
            { name: 'vkPeerId', type: 'TEXT' },
            { name: 'maxUserId', type: 'TEXT' },
            { name: 'maxChatId', type: 'TEXT' },
        ];
        for (const col of vkMaxClientCols) {
            try {
                this.db.exec(`ALTER TABLE clients ADD COLUMN ${col.name} ${col.type}`);
            } catch (e) { /* column already exists, ignore */ }
        }

        // Ensure channel column on messages table
        try {
            this.db.exec("ALTER TABLE messages ADD COLUMN channel TEXT DEFAULT 'whatsapp'");
        } catch (e) { /* column already exists, ignore */ }
    }

    // Migration for RAG vector support (adds new columns and indexes)
    migrateRagSchema() {
        try {
            const kbColumns = this.all("PRAGMA table_info(knowledge_base)");
            const columnNames = kbColumns.map(c => c.name);

            if (!columnNames.includes('contentHash')) {
                try { this.db.exec('ALTER TABLE knowledge_base ADD COLUMN contentHash TEXT'); } catch(e) {}
                Logger.info('Added contentHash column to knowledge_base');
            }

            if (!columnNames.includes('mimeType')) {
                try { this.db.exec('ALTER TABLE knowledge_base ADD COLUMN mimeType TEXT'); } catch(e) {}
                Logger.info('Added mimeType column to knowledge_base');
            }

            if (!columnNames.includes('fileSize')) {
                try { this.db.exec('ALTER TABLE knowledge_base ADD COLUMN fileSize INTEGER'); } catch(e) {}
                Logger.info('Added fileSize column to knowledge_base');
            }

            if (!columnNames.includes('chunkCount')) {
                try { this.db.exec('ALTER TABLE knowledge_base ADD COLUMN chunkCount INTEGER DEFAULT 0'); } catch(e) {}
                Logger.info('Added chunkCount column to knowledge_base');
            }

            if (!columnNames.includes('hasEmbeddings')) {
                try { this.db.exec('ALTER TABLE knowledge_base ADD COLUMN hasEmbeddings INTEGER DEFAULT 0'); } catch(e) {}
                Logger.info('Added hasEmbeddings column to knowledge_base');
            }

            if (!columnNames.includes('version')) {
                try { this.db.exec('ALTER TABLE knowledge_base ADD COLUMN version INTEGER DEFAULT 1'); } catch(e) {}
                Logger.info('Added version column to knowledge_base');
            }

            if (!columnNames.includes('isCurrent')) {
                try { this.db.exec('ALTER TABLE knowledge_base ADD COLUMN isCurrent INTEGER DEFAULT 1'); } catch(e) {}
                Logger.info('Added isCurrent column to knowledge_base');
            }

            const chunkColumns = this.all("PRAGMA table_info(kb_chunks)");
            const chunkColumnNames = chunkColumns.map(c => c.name);

            if (!chunkColumnNames.includes('searchText')) {
                try { this.db.exec('ALTER TABLE kb_chunks ADD COLUMN searchText TEXT'); } catch(e) {}
                Logger.info('Added searchText column to kb_chunks');
            }

            if (!chunkColumnNames.includes('section')) {
                try { this.db.exec('ALTER TABLE kb_chunks ADD COLUMN section TEXT'); } catch(e) {}
                Logger.info('Added section column to kb_chunks');
            }

            this.db.exec(`
                CREATE INDEX IF NOT EXISTS idx_kb_chunks_kbId ON kb_chunks(kbId);
                CREATE INDEX IF NOT EXISTS idx_knowledge_base_instanceId ON knowledge_base(instanceId);
                CREATE INDEX IF NOT EXISTS idx_knowledge_base_instance_current ON knowledge_base(instanceId, isCurrent, createdAt DESC);
                CREATE INDEX IF NOT EXISTS idx_knowledge_base_hash ON knowledge_base(instanceId, contentHash);
            `);

            this.backfillChunkSearchText();
            this.ensureChunkSearchIndex();

            this.db.exec(`
                CREATE TABLE IF NOT EXISTS rag_search_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    instanceId INTEGER NOT NULL,
                    query TEXT NOT NULL,
                    searchType TEXT,
                    resultsCount INTEGER,
                    topScore REAL,
                    avgScore REAL,
                    responseTimeMs INTEGER,
                    wasUsedByAI INTEGER DEFAULT 0,
                    clientFeedback TEXT,
                    createdAt TEXT DEFAULT CURRENT_TIMESTAMP
                )
            `);
            try {
                this.db.exec('CREATE INDEX IF NOT EXISTS idx_rag_search_log_instance ON rag_search_log(instanceId, createdAt DESC)');
            } catch (e) {}

            Logger.success('RAG schema migration completed');

        } catch (error) {
            Logger.warn('RAG schema migration error (may already be migrated):', error.message);
        }
    }

    migrateAiProviderDefaults() {
        try {
            const result = this.run(`
                UPDATE instances
                SET
                    aiProvider = ?,
                    yandexGptModelUri = CASE
                        WHEN yandexGptModelUri IS NULL OR TRIM(yandexGptModelUri) = '' THEN ?
                        ELSE yandexGptModelUri
                    END
                WHERE aiProvider IS NULL
                   OR TRIM(aiProvider) = ''
                   OR LOWER(aiProvider) = 'openrouter'
            `, [DEFAULT_AI_PROVIDER, DEFAULT_CHAT_MODEL]);

            if (result.changes > 0) {
                Logger.info(`Migrated ${result.changes} instance(s) to AITunnel AI provider`);
            }
        } catch (error) {
            Logger.warn('AI provider default migration error:', error.message);
        }
    }

    // --- Instance Methods ---

    async createInstance(data) {
        const { name } = data;
        const aiProvider = data.aiProvider || DEFAULT_AI_PROVIDER;
        const yandexGptModelUri = data.yandexGptModelUri || DEFAULT_CHAT_MODEL;
        const aiResponseFormat = data.aiResponseFormat || 'json_object';
        this.run(
            'INSERT INTO instances (name, aiProvider, yandexGptModelUri, aiResponseFormat) VALUES (?, ?, ?, ?)',
            [name, aiProvider, yandexGptModelUri, aiResponseFormat]
        );
        return this.get('SELECT * FROM instances WHERE id = last_insert_rowid()');
    }

    async getInstances() {
        return this.all('SELECT * FROM instances ORDER BY id ASC');
    }

    async getInstance(id) {
        return this.get('SELECT * FROM instances WHERE id = ?', [id]);
    }

    async getInstanceByGreenApi(greenApiInstance) {
        return this.get('SELECT * FROM instances WHERE greenApiInstance = ?', [greenApiInstance]);
    }

    async updateInstance(id, data) {
        const sets = [];
        const params = [];

        const fields = [
            'name', 'greenApiInstance', 'greenApiToken', 'greenApiUrl',
            'aiProvider',
            'yandexGptKey', 'yandexGptFolderId', 'yandexGptModelUri',
            'aiTemperature', 'aiResponseFormat',
            'systemPrompt',
            'yclientsLink', 'yclientsCompanyId', 'yclientsFormId',
            'crmIntegration', 'amoCrmDomain', 'amoCrmAccessToken', 'bitrix24WebhookUrl',
            'followUpEnabled', 'followUpDelay', 'followUpText',
            'isActive',
            'telegramBotToken', 'telegramBotUsername',
            'emailSmtpHost', 'emailSmtpPort', 'emailSmtpUser', 'emailSmtpPass',
            'emailImapHost', 'emailImapPort', 'emailImapUser', 'emailImapPass',
            'emailFromName', 'defaultLanguage', 'autoTranslate',
            'dynamicPricingEnabled', 'dynamicPricingRules', 'smartTriggersEnabled',
            'vkGroupToken', 'vkGroupId', 'vkGroupName',
            'maxBotToken', 'maxBotName', 'maxBotUsername',
            'salesGoal',
            'yookassaShopId', 'yookassaSecretKey'
        ];

        fields.forEach(field => {
            if (data[field] !== undefined) {
                sets.push(`${field} = ?`);
                params.push(data[field]);
            }
        });

        if (sets.length === 0) return null;

        sets.push('updatedAt = CURRENT_TIMESTAMP');
        params.push(id);

        this.run(`UPDATE instances SET ${sets.join(', ')} WHERE id = ?`, params);
        return this.getInstance(id);
    }

    // --- Client Methods ---

    async getClient(instanceId, chatId) {
        return this.get('SELECT * FROM clients WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
    }

    async getOrCreateClient(instanceId, chatId, senderName) {
        let client = this.get('SELECT * FROM clients WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        if (!client) {
            this.run(
                'INSERT INTO clients (instanceId, chatId, senderName, lastStatusChangeAt) VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
                [instanceId, chatId, senderName]
            );
            client = this.get('SELECT * FROM clients WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        }
        return client;
    }

    async updateClientStatus(instanceId, chatId, status, reason = null, changedBy = 'ai') {
        if (!VALID_STATUSES.includes(status)) {
            throw new Error(`Invalid lead status: "${status}". Valid: ${VALID_STATUSES.join(', ')}`);
        }

        const client = this.get('SELECT leadStatus FROM clients WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        const fromStatus = client ? client.leadStatus : 'new';

        this.run(
            `UPDATE clients SET leadStatus = ?, lastStatusChangeAt = CURRENT_TIMESTAMP, followUpSentAt = NULL, updatedAt = CURRENT_TIMESTAMP WHERE instanceId = ? AND chatId = ?`,
            [status, instanceId, chatId]
        );

        // Log status transition
        this.run(
            `INSERT INTO lead_status_history (instanceId, chatId, fromStatus, toStatus, reason, changedBy) VALUES (?, ?, ?, ?, ?, ?)`,
            [instanceId, chatId, fromStatus, status, reason, changedBy]
        );
    }

    async getStatusHistory(instanceId, chatId) {
        return this.all(
            'SELECT * FROM lead_status_history WHERE instanceId = ? AND chatId = ? ORDER BY createdAt DESC LIMIT 20',
            [instanceId, chatId]
        );
    }

    async saveMessage(instanceId, chatId, senderName, content, role, aiThought = null) {
        this.run(
            `INSERT INTO messages (instanceId, chatId, senderName, messageType, content, role, aiThought) VALUES (?, ?, ?, 'text', ?, ?, ?)`,
            [instanceId, chatId, senderName, content, role, aiThought]
        );
        this.run(
            `UPDATE clients SET lastMessage = ?, lastMessageTime = CURRENT_TIMESTAMP, updatedAt = CURRENT_TIMESTAMP WHERE instanceId = ? AND chatId = ?`,
            [content, instanceId, chatId]
        );
    }

    async getClientHistory(instanceId, chatId, limit = 10) {
        const rows = this.all(
            `SELECT * FROM messages WHERE instanceId = ? AND chatId = ? ORDER BY timestamp DESC LIMIT ?`,
            [instanceId, chatId, limit]
        );
        return rows.reverse();
    }

    // --- Tags ---

    async updateClientTags(instanceId, chatId, tags) {
        const tagsJson = JSON.stringify(Array.isArray(tags) ? tags : []);
        this.run(
            'UPDATE clients SET tags = ?, updatedAt = CURRENT_TIMESTAMP WHERE instanceId = ? AND chatId = ?',
            [tagsJson, instanceId, chatId]
        );
    }

    // --- Stats ---

    async getClientCount(instanceId) {
        const row = this.get('SELECT COUNT(*) as count FROM clients WHERE instanceId = ?', [instanceId]);
        return row ? row.count : 0;
    }

    async getMessageCountToday(instanceId) {
        const row = this.get(
            "SELECT COUNT(*) as count FROM messages WHERE instanceId = ? AND date(timestamp) = date('now')",
            [instanceId]
        );
        return row ? row.count : 0;
    }

    async getClients(instanceId) {
        return this.all(
            'SELECT * FROM clients WHERE instanceId = ? ORDER BY updatedAt DESC',
            [instanceId]
        );
    }

    async getMessages(instanceId, chatId) {
        return this.all(
            'SELECT * FROM messages WHERE instanceId = ? AND chatId = ? ORDER BY timestamp ASC',
            [instanceId, chatId]
        );
    }

    // Get recent N messages (for conversation context in RAG)
    async getRecentMessages(instanceId, chatId, limit = 3) {
        return this.all(
            'SELECT * FROM messages WHERE instanceId = ? AND chatId = ? ORDER BY timestamp DESC LIMIT ?',
            [instanceId, chatId, limit]
        ).reverse(); // Return in chronological order
    }

    async getStats(instanceId) {
        const clientCount = await this.getClientCount(instanceId);
        const messagesToday = await this.getMessageCountToday(instanceId);

        // Get counts for each status
        const statusRows = this.all(
            "SELECT leadStatus, COUNT(*) as count FROM clients WHERE instanceId = ? GROUP BY leadStatus",
            [instanceId]
        );

        const pipeline = {
            new: 0,
            qualified: 0,
            audit: 0,
            offer: 0,
            booked: 0,
            junk: 0
        };

        statusRows.forEach(row => {
            if (pipeline[row.leadStatus] !== undefined) {
                pipeline[row.leadStatus] = row.count;
            } else {
                pipeline['new'] += row.count;
            }
        });

        const activeLeads = pipeline.qualified + pipeline.audit + pipeline.offer + pipeline.booked;
        const booked = pipeline.booked;

        const meaningfulLeads = clientCount - pipeline.junk;
        const conversion = meaningfulLeads > 0 ? Math.round((booked / meaningfulLeads) * 100) : 0;

        const dynamicsQuery = `
            SELECT date(createdAt) as date, COUNT(*) as count
            FROM clients 
            WHERE instanceId = ? AND createdAt >= date('now', '-7 days')
            GROUP BY date(createdAt)
            ORDER BY date(createdAt) ASC
        `;
        const last7DaysLeads = this.all(dynamicsQuery, [instanceId]);

        const dynamics = [];
        for (let i = 6; i >= 0; i--) {
            const date = new Date();
            date.setDate(date.getDate() - i);
            const dateStr = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
            const found = last7DaysLeads.find(r => r.date === dateStr);
            dynamics.push({
                date: date.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric' }),
                leads: found ? found.count : 0
            });
        }

        return {
            activeLeads,
            messagesToday,
            booked,
            conversion,
            totalClients: clientCount,
            pipeline,
            dynamics
        };
    }

    async updateClientCrmIds(instanceId, chatId, contactId, leadId) {
        this.run(
            'UPDATE clients SET crmContactId = ?, crmLeadId = ?, updatedAt = CURRENT_TIMESTAMP WHERE instanceId = ? AND chatId = ?',
            [contactId, leadId, instanceId, chatId]
        );
    }

    async deleteInstance(id) {
        // Delete from all related tables (cascade)
        this.run('DELETE FROM trigger_log WHERE instanceId = ?', [id]);
        this.run('DELETE FROM client_sequences WHERE instanceId = ?', [id]);
        this.run('DELETE FROM optimal_contact_times WHERE instanceId = ?', [id]);
        this.run('DELETE FROM client_profiles WHERE instanceId = ?', [id]);
        this.run('DELETE FROM lead_status_history WHERE instanceId = ?', [id]);
        this.run('DELETE FROM messages WHERE instanceId = ?', [id]);
        this.run('DELETE FROM clients WHERE instanceId = ?', [id]);
        this.run('DELETE FROM templates WHERE instanceId = ?', [id]);
        this.run('DELETE FROM push_subscriptions WHERE instanceId = ?', [id]);
        // Delete sequence steps via sequence IDs
        const seqs = this.all('SELECT id FROM message_sequences WHERE instanceId = ?', [id]);
        for (const seq of seqs) {
            this.run('DELETE FROM sequence_steps WHERE sequenceId = ?', [seq.id]);
        }
        this.run('DELETE FROM message_sequences WHERE instanceId = ?', [id]);
        this.run('DELETE FROM smart_triggers WHERE instanceId = ?', [id]);
        this.run('DELETE FROM instances WHERE id = ?', [id]);
    }

    // --- Templates ---

    async getTemplates(instanceId) {
        return this.all('SELECT * FROM templates WHERE instanceId = ? ORDER BY createdAt ASC', [instanceId]);
    }

    async createTemplate(instanceId, label, text) {
        this.run('INSERT INTO templates (instanceId, label, text) VALUES (?, ?, ?)', [instanceId, label, text]);
        return this.get('SELECT * FROM templates WHERE id = last_insert_rowid()');
    }

    async deleteTemplate(id) {
        this.run('DELETE FROM templates WHERE id = ?', [id]);
    }

    // --- Push Subscriptions ---

    async savePushSubscription(endpoint, p256dh, auth, instanceId = null) {
        try {
            this.run(
                'INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth, instanceId) VALUES (?, ?, ?, ?)',
                [endpoint, p256dh, auth, instanceId]
            );
        } catch (e) {
            Logger.warn('savePushSubscription error:', e.message);
        }
    }

    async getPushSubscriptions(instanceId = null) {
        if (instanceId) {
            return this.all(
                'SELECT * FROM push_subscriptions WHERE instanceId = ? OR instanceId IS NULL',
                [instanceId]
            );
        }
        return this.all('SELECT * FROM push_subscriptions');
    }

    async deletePushSubscription(endpoint) {
        this.run('DELETE FROM push_subscriptions WHERE endpoint = ?', [endpoint]);
    }

    // --- Follow-up: get stuck leads ---

    async getStuckLeads(hoursThreshold = 24) {
        return this.all(`
            SELECT c.*, i.greenApiInstance, i.greenApiToken, i.greenApiUrl, i.systemPrompt,
                   i.aiProvider, i.yandexGptKey, i.yandexGptFolderId, i.yandexGptModelUri,
                   i.aiTemperature, i.aiResponseFormat, i.isActive
            FROM clients c
            JOIN instances i ON c.instanceId = i.id
            WHERE c.leadStatus NOT IN ('booked', 'junk')
              AND c.followUpSentAt IS NULL
              AND i.isActive = 1
              AND i.greenApiInstance IS NOT NULL
              AND i.greenApiToken IS NOT NULL
              AND (
                  c.lastStatusChangeAt IS NULL
                  OR (julianday('now') - julianday(c.lastStatusChangeAt)) * 24 >= ?
              )
        `, [hoursThreshold]);
    }

    async markFollowUpSent(instanceId, chatId) {
        this.run(
            'UPDATE clients SET followUpSentAt = CURRENT_TIMESTAMP WHERE instanceId = ? AND chatId = ?',
            [instanceId, chatId]
        );
    }

    // --- Analytics: Funnel Transitions ---
    async getFunnelTransitions(instanceId) {
        return this.all(`
            SELECT fromStatus, toStatus, COUNT(*) as count
            FROM lead_status_history
            WHERE instanceId = ? AND fromStatus IS NOT NULL
            GROUP BY fromStatus, toStatus
            ORDER BY count DESC
        `, [instanceId]);
    }

    // --- Analytics: Average Time Per Status ---
    async getAvgTimePerStatus(instanceId) {
        // For each status transition, compute how long leads stayed in the fromStatus
        const rows = this.all(`
            SELECT
                h.fromStatus as status,
                COUNT(*) as sampleCount,
                AVG(
                    (julianday(h.createdAt) - julianday(
                        COALESCE(
                            (SELECT h2.createdAt FROM lead_status_history h2
                             WHERE h2.instanceId = h.instanceId
                               AND h2.chatId = h.chatId
                               AND h2.toStatus = h.fromStatus
                               AND h2.createdAt < h.createdAt
                             ORDER BY h2.createdAt DESC LIMIT 1),
                            (SELECT c.createdAt FROM clients c
                             WHERE c.instanceId = h.instanceId AND c.chatId = h.chatId)
                        )
                    )) * 24
                ) as avgHours
            FROM lead_status_history h
            WHERE h.instanceId = ? AND h.fromStatus IS NOT NULL
            GROUP BY h.fromStatus
        `, [instanceId]);

        return rows.map(r => ({
            status: r.status,
            sampleCount: r.sampleCount,
            avgHours: r.avgHours ? Math.round(r.avgHours * 10) / 10 : 0
        }));
    }

    // --- Save message with channel ---
    async saveMessageWithChannel(instanceId, chatId, senderName, content, role, channel = 'whatsapp', aiThought = null) {
        this.run(
            `INSERT INTO messages (instanceId, chatId, senderName, messageType, content, role, aiThought, channel) VALUES (?, ?, ?, 'text', ?, ?, ?, ?)`,
            [instanceId, chatId, senderName, content, role, aiThought, channel]
        );
        this.run(
            `UPDATE clients SET lastMessage = ?, lastMessageTime = CURRENT_TIMESTAMP, updatedAt = CURRENT_TIMESTAMP WHERE instanceId = ? AND chatId = ?`,
            [content, instanceId, chatId]
        );
    }

    // --- Client Profile (Digital Twin) ---

    async getClientProfile(instanceId, chatId) {
        return this.get('SELECT * FROM client_profiles WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
    }

    async upsertClientProfile(instanceId, chatId, profileData) {
        const existing = this.get('SELECT id FROM client_profiles WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        if (existing) {
            const sets = [];
            const params = [];
            const fields = ['needs', 'budget', 'objections', 'interests', 'communicationStyle', 'decisionSpeed',
                'preferredChannel', 'language', 'timezone', 'sentimentScore', 'conversionProbability', 'rawProfileJson'];
            fields.forEach(f => {
                if (profileData[f] !== undefined) {
                    sets.push(`${f} = ?`);
                    params.push(typeof profileData[f] === 'object' ? JSON.stringify(profileData[f]) : profileData[f]);
                }
            });
            if (sets.length === 0) return existing;
            sets.push('lastProfileUpdate = CURRENT_TIMESTAMP', 'updatedAt = CURRENT_TIMESTAMP');
            params.push(instanceId, chatId);
            this.run(`UPDATE client_profiles SET ${sets.join(', ')} WHERE instanceId = ? AND chatId = ?`, params);
        } else {
            const interests = profileData.interests ? (typeof profileData.interests === 'string' ? profileData.interests : JSON.stringify(profileData.interests)) : '[]';
            this.run(
                `INSERT INTO client_profiles (instanceId, chatId, needs, budget, objections, interests, communicationStyle, decisionSpeed, preferredChannel, language, timezone, sentimentScore, conversionProbability, rawProfileJson, lastProfileUpdate)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
                [instanceId, chatId, profileData.needs || null, profileData.budget || null, profileData.objections || null,
                    interests, profileData.communicationStyle || 'casual', profileData.decisionSpeed || 'medium',
                    profileData.preferredChannel || 'whatsapp', profileData.language || 'ru', profileData.timezone || null,
                    profileData.sentimentScore || 0.5, profileData.conversionProbability || 0, profileData.rawProfileJson || null]
            );
        }
        return this.getClientProfile(instanceId, chatId);
    }

    // --- Optimal Contact Times ---

    async upsertContactTime(instanceId, chatId, dayOfWeek, hourSlot, responseTimeSec) {
        const existing = this.get(
            'SELECT * FROM optimal_contact_times WHERE instanceId = ? AND chatId = ? AND dayOfWeek = ? AND hourSlot = ?',
            [instanceId, chatId, dayOfWeek, hourSlot]
        );
        if (existing) {
            const newCount = existing.responseCount + 1;
            const newAvg = ((existing.avgResponseTimeSec * existing.responseCount) + responseTimeSec) / newCount;
            this.run(
                'UPDATE optimal_contact_times SET responseCount = ?, avgResponseTimeSec = ? WHERE id = ?',
                [newCount, newAvg, existing.id]
            );
        } else {
            this.run(
                'INSERT INTO optimal_contact_times (instanceId, chatId, dayOfWeek, hourSlot, responseCount, avgResponseTimeSec) VALUES (?, ?, ?, ?, 1, ?)',
                [instanceId, chatId, dayOfWeek, hourSlot, responseTimeSec]
            );
        }
    }

    async getContactTimes(instanceId, chatId) {
        return this.all(
            'SELECT * FROM optimal_contact_times WHERE instanceId = ? AND chatId = ? ORDER BY responseCount DESC',
            [instanceId, chatId]
        );
    }

    // --- Smart Triggers ---

    async getTriggers(instanceId) {
        return this.all('SELECT * FROM smart_triggers WHERE instanceId = ? ORDER BY priority DESC, createdAt ASC', [instanceId]);
    }

    async getActiveTriggers(instanceId) {
        return this.all('SELECT * FROM smart_triggers WHERE instanceId = ? AND isActive = 1 ORDER BY priority DESC', [instanceId]);
    }

    async getTrigger(triggerId) {
        return this.get('SELECT * FROM smart_triggers WHERE id = ?', [triggerId]);
    }

    async createTrigger(instanceId, data) {
        this.run(
            `INSERT INTO smart_triggers (instanceId, name, triggerType, conditions, actionType, actionData, priority, maxExecutions, cooldownMinutes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [instanceId, data.name, data.triggerType, JSON.stringify(data.conditions || {}),
                data.actionType, JSON.stringify(data.actionData || {}),
                data.priority || 0, data.maxExecutions || 0, data.cooldownMinutes || 60]
        );
        return this.get('SELECT * FROM smart_triggers WHERE id = last_insert_rowid()');
    }

    async updateTrigger(triggerId, data) {
        const sets = [];
        const params = [];
        const fields = ['name', 'isActive', 'triggerType', 'conditions', 'actionType', 'actionData', 'priority', 'maxExecutions', 'cooldownMinutes'];
        fields.forEach(f => {
            if (data[f] !== undefined) {
                sets.push(`${f} = ?`);
                params.push(typeof data[f] === 'object' ? JSON.stringify(data[f]) : data[f]);
            }
        });
        if (sets.length === 0) return null;
        sets.push('updatedAt = CURRENT_TIMESTAMP');
        params.push(triggerId);
        this.run(`UPDATE smart_triggers SET ${sets.join(', ')} WHERE id = ?`, params);
        return this.getTrigger(triggerId);
    }

    async deleteTrigger(triggerId) {
        this.run('DELETE FROM trigger_log WHERE triggerId = ?', [triggerId]);
        this.run('DELETE FROM smart_triggers WHERE id = ?', [triggerId]);
    }

    // --- Trigger Log ---

    async logTriggerExecution(instanceId, chatId, triggerId, triggerType, actionType, details = {}) {
        this.run(
            'INSERT INTO trigger_log (instanceId, chatId, triggerId, triggerType, actionType, details) VALUES (?, ?, ?, ?, ?, ?)',
            [instanceId, chatId, triggerId, triggerType, actionType, JSON.stringify(details)]
        );
    }

    async getTriggerLog(instanceId, limit = 50) {
        return this.all(
            `SELECT tl.*, st.name as triggerName FROM trigger_log tl
             LEFT JOIN smart_triggers st ON tl.triggerId = st.id
             WHERE tl.instanceId = ? ORDER BY tl.createdAt DESC LIMIT ?`,
            [instanceId, limit]
        );
    }

    async getTriggerExecutionCount(instanceId, chatId, triggerId) {
        const row = this.get(
            'SELECT COUNT(*) as count FROM trigger_log WHERE instanceId = ? AND chatId = ? AND triggerId = ?',
            [instanceId, chatId, triggerId]
        );
        return row ? row.count : 0;
    }

    async getLastTriggerExecution(instanceId, chatId, triggerId) {
        return this.get(
            'SELECT * FROM trigger_log WHERE instanceId = ? AND chatId = ? AND triggerId = ? ORDER BY createdAt DESC LIMIT 1',
            [instanceId, chatId, triggerId]
        );
    }

    // --- Message Sequences ---

    async getSequences(instanceId) {
        return this.all('SELECT * FROM message_sequences WHERE instanceId = ? ORDER BY createdAt DESC', [instanceId]);
    }

    async getSequence(seqId) {
        return this.get('SELECT * FROM message_sequences WHERE id = ?', [seqId]);
    }

    async createSequence(instanceId, data) {
        this.run(
            'INSERT INTO message_sequences (instanceId, name, description, targetSegment) VALUES (?, ?, ?, ?)',
            [instanceId, data.name, data.description || null, JSON.stringify(data.targetSegment || {})]
        );
        return this.get('SELECT * FROM message_sequences WHERE id = last_insert_rowid()');
    }

    async updateSequence(seqId, data) {
        const sets = [];
        const params = [];
        ['name', 'description', 'targetSegment', 'isActive'].forEach(f => {
            if (data[f] !== undefined) {
                sets.push(`${f} = ?`);
                params.push(typeof data[f] === 'object' ? JSON.stringify(data[f]) : data[f]);
            }
        });
        if (sets.length === 0) return null;
        sets.push('updatedAt = CURRENT_TIMESTAMP');
        params.push(seqId);
        this.run(`UPDATE message_sequences SET ${sets.join(', ')} WHERE id = ?`, params);
        return this.getSequence(seqId);
    }

    async deleteSequence(seqId) {
        this.run('DELETE FROM client_sequences WHERE sequenceId = ?', [seqId]);
        this.run('DELETE FROM sequence_steps WHERE sequenceId = ?', [seqId]);
        this.run('DELETE FROM message_sequences WHERE id = ?', [seqId]);
    }

    // --- Sequence Steps ---

    async getSequenceSteps(seqId) {
        return this.all('SELECT * FROM sequence_steps WHERE sequenceId = ? ORDER BY stepOrder ASC', [seqId]);
    }

    async addSequenceStep(seqId, data) {
        const maxOrder = this.get('SELECT MAX(stepOrder) as maxO FROM sequence_steps WHERE sequenceId = ?', [seqId]);
        const order = data.stepOrder || ((maxOrder?.maxO || 0) + 1);
        this.run(
            'INSERT INTO sequence_steps (sequenceId, stepOrder, delayMinutes, messageTemplate, useAiPersonalization, channelOverride) VALUES (?, ?, ?, ?, ?, ?)',
            [seqId, order, data.delayMinutes || 60, data.messageTemplate, data.useAiPersonalization || 0, data.channelOverride || null]
        );
        return this.get('SELECT * FROM sequence_steps WHERE id = last_insert_rowid()');
    }

    async updateSequenceStep(stepId, data) {
        const sets = [];
        const params = [];
        ['stepOrder', 'delayMinutes', 'messageTemplate', 'useAiPersonalization', 'channelOverride'].forEach(f => {
            if (data[f] !== undefined) {
                sets.push(`${f} = ?`);
                params.push(data[f]);
            }
        });
        if (sets.length === 0) return null;
        params.push(stepId);
        this.run(`UPDATE sequence_steps SET ${sets.join(', ')} WHERE id = ?`, params);
        return this.get('SELECT * FROM sequence_steps WHERE id = ?', [stepId]);
    }

    async deleteSequenceStep(stepId) {
        this.run('DELETE FROM sequence_steps WHERE id = ?', [stepId]);
    }

    // --- Client Sequences ---

    async getActiveClientSequences() {
        return this.all(
            `SELECT cs.*, ms.name as sequenceName, ms.instanceId
             FROM client_sequences cs
             JOIN message_sequences ms ON cs.sequenceId = ms.id
             WHERE cs.status = 'active' AND cs.nextStepAt <= datetime('now')`
        );
    }

    async assignClientToSequence(instanceId, chatId, sequenceId) {
        const existing = this.get(
            "SELECT * FROM client_sequences WHERE instanceId = ? AND chatId = ? AND sequenceId = ? AND status IN ('active', 'paused')",
            [instanceId, chatId, sequenceId]
        );
        if (existing) return existing;

        const firstStep = this.get('SELECT * FROM sequence_steps WHERE sequenceId = ? ORDER BY stepOrder ASC LIMIT 1', [sequenceId]);
        const delayMin = parseInt(firstStep ? firstStep.delayMinutes : 60) || 60;
        const delayParam = '+' + delayMin + ' minutes';
        this.run(
            `INSERT INTO client_sequences (instanceId, chatId, sequenceId, currentStep, status, nextStepAt)
             VALUES (?, ?, ?, 0, 'active', datetime('now', ?))`,
            [instanceId, chatId, sequenceId, delayParam]
        );
        return this.get('SELECT * FROM client_sequences WHERE id = last_insert_rowid()');
    }

    async updateClientSequence(id, data) {
        const sets = [];
        const params = [];
        ['currentStep', 'status', 'nextStepAt', 'completedAt'].forEach(f => {
            if (data[f] !== undefined) {
                sets.push(`${f} = ?`);
                params.push(data[f]);
            }
        });
        if (sets.length === 0) return;
        params.push(id);
        this.run(`UPDATE client_sequences SET ${sets.join(', ')} WHERE id = ?`, params);
    }

    async pauseClientSequences(instanceId, chatId) {
        this.run(
            "UPDATE client_sequences SET status = 'paused' WHERE instanceId = ? AND chatId = ? AND status = 'active'",
            [instanceId, chatId]
        );
    }

    async getClientActiveSequences(instanceId, chatId) {
        return this.all(
            "SELECT cs.*, ms.name as sequenceName FROM client_sequences cs JOIN message_sequences ms ON cs.sequenceId = ms.id WHERE cs.instanceId = ? AND cs.chatId = ? AND cs.status IN ('active', 'paused') ORDER BY cs.startedAt DESC",
            [instanceId, chatId]
        );
    }

    // --- Client helpers for channels ---

    async updateClientChannel(instanceId, chatId, channel) {
        this.run(
            'UPDATE clients SET preferredChannel = ?, updatedAt = CURRENT_TIMESTAMP WHERE instanceId = ? AND chatId = ?',
            [channel, instanceId, chatId]
        );
    }

    async updateClientLanguage(instanceId, chatId, language) {
        this.run(
            'UPDATE clients SET detectedLanguage = ?, updatedAt = CURRENT_TIMESTAMP WHERE instanceId = ? AND chatId = ?',
            [language, instanceId, chatId]
        );
    }

    async getClientByTelegram(instanceId, telegramChatId) {
        return this.get('SELECT * FROM clients WHERE instanceId = ? AND telegramChatId = ?', [instanceId, telegramChatId]);
    }

    async getClientByEmail(instanceId, emailAddress) {
        return this.get('SELECT * FROM clients WHERE instanceId = ? AND emailAddress = ?', [instanceId, emailAddress]);
    }

    async getClientByVk(instanceId, vkUserId) {
        return this.get('SELECT * FROM clients WHERE instanceId = ? AND vkUserId = ?', [instanceId, vkUserId]);
    }

    async getClientByMax(instanceId, maxUserId) {
        return this.get('SELECT * FROM clients WHERE instanceId = ? AND maxUserId = ?', [instanceId, maxUserId]);
    }

    async getInstanceByTelegramToken(token) {
        return this.get('SELECT * FROM instances WHERE telegramBotToken = ?', [token]);
    }

    async getMessageCount(instanceId, chatId) {
        const row = this.get('SELECT COUNT(*) as count FROM messages WHERE instanceId = ? AND chatId = ? AND role = ?', [instanceId, chatId, 'user']);
        return row ? row.count : 0;
    }

    async getSilentClientsForFollowUp(instanceId, delayHours) {
        return this.all(`
            SELECT * FROM clients
            WHERE instanceId = ?
              AND leadStatus NOT IN ('booked', 'junk')
              AND followUpSentAt IS NULL
              AND (
                  lastMessageTime IS NULL
                  OR (julianday('now') - julianday(lastMessageTime)) * 24 >= ?
              )
        `, [instanceId, delayHours]);
    }

    async getClientsForTrigger(instanceId, statuses = null) {
        if (statuses && statuses.length > 0) {
            const placeholders = statuses.map(() => '?').join(',');
            return this.all(
                `SELECT * FROM clients WHERE instanceId = ? AND leadStatus IN (${placeholders})`,
                [instanceId, ...statuses]
            );
        }
        return this.all('SELECT * FROM clients WHERE instanceId = ?', [instanceId]);
    }

    async getRecentStatusChanges(instanceId, minutes = 1) {
        const safeMinutes = parseInt(minutes) || 1;
        const minutesParam = '-' + safeMinutes + ' minutes';
        return this.all(
            `SELECT * FROM lead_status_history WHERE instanceId = ? AND createdAt >= datetime('now', ?)`,
            [instanceId, minutesParam]
        );
    }

    // --- Analytics: Export Leads with History ---
    async getLeadsForExport(instanceId, dateFrom = null, dateTo = null) {
        let sql = `SELECT * FROM clients WHERE instanceId = ?`;
        const params = [instanceId];

        if (dateFrom) {
            sql += ` AND createdAt >= ?`;
            params.push(dateFrom);
        }
        if (dateTo) {
            sql += ` AND createdAt <= ?`;
            params.push(dateTo + 'T23:59:59');
        }

        sql += ` ORDER BY updatedAt DESC`;
        const leads = this.all(sql, params);

        // Attach status history to each lead
        for (const lead of leads) {
            lead.statusHistory = this.all(
                `SELECT * FROM lead_status_history WHERE instanceId = ? AND chatId = ? ORDER BY createdAt ASC`,
                [instanceId, lead.chatId]
            );
        }

        return leads;
    }
    // --- KNOWLEDGE BASE (RAG) ---

    addKnowledgeBaseFile(instanceId, filename, originalName, contentHash = null, mimeType = null, fileSize = null, version = 1) {
        const stmt = this.db.prepare(`
            INSERT INTO knowledge_base (instanceId, filename, originalName, contentHash, mimeType, fileSize, version, isCurrent) 
            VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `);
        try {
            const result = stmt.run(instanceId, filename, originalName, contentHash, mimeType, fileSize, version);
            return result.lastInsertRowid;
        } catch (error) {
            if (error.message && error.message.includes('UNIQUE constraint failed')) {
                const existing = this.get('SELECT id FROM knowledge_base WHERE contentHash = ? AND instanceId = ?', [contentHash, instanceId]);
                return existing ? existing.id : null;
            }
            throw error;
        }
    }

    getKnowledgeBaseByHash(instanceId, contentHash) {
        return this.get(`
            SELECT *
            FROM knowledge_base
            WHERE instanceId = ? AND contentHash = ?
            ORDER BY createdAt DESC
            LIMIT 1
        `, [instanceId, contentHash]);
    }

    getCurrentKnowledgeBaseFileByName(instanceId, originalName) {
        return this.get(`
            SELECT *
            FROM knowledge_base
            WHERE instanceId = ? AND originalName = ? AND isCurrent = 1
            ORDER BY version DESC, createdAt DESC
            LIMIT 1
        `, [instanceId, originalName]);
    }

    async getKnowledgeBaseFiles(instanceId) {
        return this.all('SELECT * FROM knowledge_base WHERE instanceId = ? AND isCurrent = 1 ORDER BY createdAt DESC', [instanceId]);
    }

    async getAllKnowledgeBaseVersions(instanceId, originalName) {
        return this.all('SELECT * FROM knowledge_base WHERE instanceId = ? AND originalName = ? ORDER BY version DESC', [instanceId, originalName]);
    }

    getAllCurrentKnowledgeBaseDocuments() {
        return this.all(`
            SELECT *
            FROM knowledge_base
            WHERE isCurrent = 1
            ORDER BY instanceId ASC, createdAt ASC
        `);
    }

    async deleteKnowledgeBaseFile(id, instanceId) {
        const transaction = this.db.transaction((kbId, ownerInstanceId) => {
            const doc = this.get(`
                SELECT id, instanceId, originalName, version, isCurrent
                FROM knowledge_base
                WHERE id = ? AND instanceId = ?
            `, [kbId, ownerInstanceId]);

            if (!doc) {
                return { deleted: 0, restoredVersion: null };
            }

            try {
                this.run(`
                    DELETE FROM kb_chunks_vec
                    WHERE chunkId IN (
                        SELECT c.id FROM kb_chunks c
                        WHERE c.kbId = ?
                    )
                `, [kbId]);
            } catch (error) {
                Logger.warn('Failed to delete vector rows for KB document:', error.message);
            }

            this.run('DELETE FROM knowledge_base WHERE id = ? AND instanceId = ?', [kbId, ownerInstanceId]);

            let restoredVersion = null;
            if (doc.isCurrent) {
                const previous = this.get(`
                    SELECT id, version
                    FROM knowledge_base
                    WHERE instanceId = ? AND originalName = ?
                    ORDER BY version DESC, createdAt DESC
                    LIMIT 1
                `, [ownerInstanceId, doc.originalName]);

                if (previous) {
                    this.run('UPDATE knowledge_base SET isCurrent = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE instanceId = ? AND originalName = ?', [
                        previous.id,
                        ownerInstanceId,
                        doc.originalName
                    ]);
                    restoredVersion = previous.version;
                }
            }

            return { deleted: 1, restoredVersion };
        });

        return transaction(id, instanceId);
    }

    async updateKnowledgeBaseStats(kbId, chunkCount, hasEmbeddings = false) {
        this.run(`
            UPDATE knowledge_base 
            SET chunkCount = ?, hasEmbeddings = ? 
            WHERE id = ?
        `, [chunkCount, hasEmbeddings ? 1 : 0, kbId]);
    }

    recalculateKnowledgeBaseStats(kbId) {
        const chunkCount = this.get('SELECT COUNT(*) as count FROM kb_chunks WHERE kbId = ?', [kbId])?.count || 0;
        let vectorCount = 0;
        try {
            vectorCount = this.get(`
                SELECT COUNT(*) as count
                FROM kb_chunks_vec
                WHERE chunkId IN (SELECT id FROM kb_chunks WHERE kbId = ?)
            `, [kbId])?.count || 0;
        } catch (error) {
            vectorCount = 0;
        }

        this.updateKnowledgeBaseStats(kbId, chunkCount, chunkCount > 0 && vectorCount >= chunkCount);
        return { chunkCount, vectorCount };
    }

    async addKnowledgeBaseChunks(kbId, chunks) {
        const stmt = this.db.prepare(`
            INSERT INTO kb_chunks (kbId, chunkIndex, text, searchText, section) 
            VALUES (?, ?, ?, ?, ?)
        `);
        const transaction = this.db.transaction((chunksArr) => {
            for (let i = 0; i < chunksArr.length; i++) {
                const chunk = chunksArr[i];
                const text = typeof chunk === 'string' ? chunk : chunk.text;
                const section = typeof chunk === 'object' ? (chunk.section || null) : null;
                const chunkIndex = typeof chunk === 'object' && Number.isInteger(chunk.chunkIndex) ? chunk.chunkIndex : i;
                stmt.run(kbId, chunkIndex, text, normalizeSearchText(text), section);
            }
        });
        transaction(chunks);
    }

    async getKnowledgeBaseChunks(instanceId) {
        return this.all(`
            SELECT c.id, c.kbId, c.chunkIndex, c.text, c.section, k.originalName
            FROM kb_chunks c
            JOIN knowledge_base k ON c.kbId = k.id
            WHERE k.instanceId = ? AND k.isCurrent = 1
            ORDER BY k.createdAt DESC, c.chunkIndex ASC
        `, [instanceId]);
    }

    async getChunksWithEmbeddings(instanceId) {
        try {
            return this.all(`
                SELECT c.id, c.kbId, c.chunkIndex, c.text, c.section, k.originalName
                FROM kb_chunks c
                JOIN kb_chunks_vec v ON c.id = v.chunkId
                JOIN knowledge_base k ON c.kbId = k.id
                WHERE k.instanceId = ? AND k.isCurrent = 1
                ORDER BY k.createdAt DESC, c.chunkIndex ASC
            `, [instanceId]);
        } catch (e) {
            return this.getKnowledgeBaseChunks(instanceId);
        }
    }

    async getChunksWithoutEmbeddings(instanceId) {
        try {
            return this.all(`
                SELECT c.id, c.kbId, c.chunkIndex, c.text, c.section, k.originalName
                FROM kb_chunks c
                JOIN knowledge_base k ON c.kbId = k.id
                WHERE k.instanceId = ? AND k.isCurrent = 1
                  AND c.id NOT IN (SELECT chunkId FROM kb_chunks_vec)
                ORDER BY c.id ASC
            `, [instanceId]);
        } catch (e) {
            return this.all(`
                SELECT c.id, c.kbId, c.chunkIndex, c.text, c.section, k.originalName
                FROM kb_chunks c
                JOIN knowledge_base k ON c.kbId = k.id
                WHERE k.instanceId = ? AND k.isCurrent = 1
                ORDER BY c.id ASC
            `, [instanceId]);
        }
    }

    getChunksForRebuild(instanceId) {
        return this.all(`
            SELECT c.id, c.kbId, c.chunkIndex, c.text, c.section, k.originalName
            FROM kb_chunks c
            JOIN knowledge_base k ON c.kbId = k.id
            WHERE k.instanceId = ? AND k.isCurrent = 1
            ORDER BY c.id ASC
        `, [instanceId]);
    }

    getChunksForKnowledgeBase(kbId) {
        return this.all(`
            SELECT c.id, c.kbId, c.chunkIndex, c.text, c.section
            FROM kb_chunks c
            WHERE c.kbId = ?
            ORDER BY c.chunkIndex ASC
        `, [kbId]);
    }

    getChunkById(instanceId, chunkId) {
        return this.get(`
            SELECT
                c.id,
                c.kbId,
                c.chunkIndex,
                c.text,
                c.searchText,
                c.section,
                k.instanceId,
                k.originalName,
                k.isCurrent
            FROM kb_chunks c
            JOIN knowledge_base k ON k.id = c.kbId
            WHERE c.id = ? AND k.instanceId = ?
            LIMIT 1
        `, [chunkId, instanceId]);
    }

    updateChunkContent(instanceId, chunkId, text, section) {
        const chunk = this.getChunkById(instanceId, chunkId);
        if (!chunk) return null;

        const searchText = normalizeSearchText(text);
        this.run(`
            UPDATE kb_chunks
            SET text = ?, searchText = ?, section = ?
            WHERE id = ?
        `, [text, searchText, section || null, chunkId]);

        return { ...chunk, text, searchText, section: section || null };
    }

    deleteChunkById(instanceId, chunkId) {
        const chunk = this.getChunkById(instanceId, chunkId);
        if (!chunk) return null;

        try {
            this.run('DELETE FROM kb_chunks_vec WHERE chunkId = ?', [chunkId]);
        } catch (error) {
            Logger.warn('Failed to delete vector row for chunk:', error.message);
        }

        this.run('DELETE FROM kb_chunks WHERE id = ?', [chunkId]);
        return chunk;
    }

    searchChunksByFTS5(instanceId, query, k = 5) {
        try {
            const results = this.all(`
                SELECT
                    c.id,
                    c.text,
                    c.section,
                    c.kbId,
                    k.originalName,
                    bm25(kb_chunks_fts) as rawRank
                FROM kb_chunks_fts f
                JOIN kb_chunks c ON c.id = f.rowid
                JOIN knowledge_base k ON c.kbId = k.id
                WHERE f.searchText MATCH ? AND k.instanceId = ? AND k.isCurrent = 1
                ORDER BY bm25(kb_chunks_fts), c.chunkIndex ASC, c.id ASC
                LIMIT ?
            `, [query, instanceId, k]);

            return results.map((row) => ({
                ...row,
                rawRank: typeof row.rawRank === 'number' ? row.rawRank : Number.MAX_SAFE_INTEGER
            }));
        } catch (error) {
            Logger.error('searchChunksByFTS5 error:', error.message);
            return [];
        }
    }

    searchChunksByVector(instanceId, queryEmbedding, k = 5) {
        try {
            const queryVec = new Float32Array(queryEmbedding);
            const queryBuf = Buffer.from(queryVec.buffer);

            const stmt = this.db.prepare(`
                SELECT 
                    v.chunkId as id,
                    v.kbId,
                    v.originalName,
                    v.distance
                FROM kb_chunks_vec v
                WHERE v.embedding MATCH ?
                  AND k = ?
                  AND v.instanceId = ?
                ORDER BY v.distance
            `);
            const rawResults = stmt.all(queryBuf, k, instanceId);

            const filtered = [];
            for (const r of rawResults) {
                const chunk = this.get('SELECT text, section FROM kb_chunks WHERE id = ?', [r.id]);
                if (chunk) {
                    filtered.push({
                        id: r.id,
                        kbId: r.kbId,
                        originalName: r.originalName,
                        text: chunk.text,
                        section: chunk.section,
                        distance: r.distance
                    });
                }
            }

            return filtered;
        } catch (error) {
            Logger.error('searchChunksByVector error (PARTITION KEY), falling back:', error.message);
            return this._searchChunksByVectorFallback(instanceId, queryEmbedding, k);
        }
    }

    _searchChunksByVectorFallback(instanceId, queryEmbedding, k = 5) {
        try {
            const queryVec = new Float32Array(queryEmbedding);
            const queryBuf = Buffer.from(queryVec.buffer);

            const kbIds = new Set(
                this.all('SELECT id FROM knowledge_base WHERE instanceId = ? AND isCurrent = 1', [instanceId])
                    .map(r => r.id)
            );

            if (kbIds.size === 0) return [];

            const fetchK = k * 3;
            const stmt = this.db.prepare(`
                SELECT 
                    v.chunkId as id,
                    v.kbId,
                    v.originalName,
                    v.distance
                FROM kb_chunks_vec v
                WHERE v.embedding MATCH ?
                  AND v.k = ?
                ORDER BY v.distance
            `);
            const rawResults = stmt.all(queryBuf, fetchK);

            const filtered = [];
            for (const r of rawResults) {
                if (!kbIds.has(r.kbId)) continue;
                const chunk = this.get('SELECT text, section FROM kb_chunks WHERE id = ?', [r.id]);
                if (chunk) {
                    filtered.push({
                        id: r.id,
                        kbId: r.kbId,
                        originalName: r.originalName,
                        text: chunk.text,
                        section: chunk.section,
                        distance: r.distance
                    });
                }
                if (filtered.length >= k) break;
            }

            return filtered;
        } catch (error) {
            Logger.error('searchChunksByVector fallback error:', error.message);
            return [];
        }
    }

    addChunkToVectorTable(chunkId, kbId, instanceId, embedding, originalName) {
        try {
            const embeddingVec = new Float32Array(embedding);
            const embeddingBuf = Buffer.from(embeddingVec.buffer);
            const stmt = this.db.prepare(`
                INSERT INTO kb_chunks_vec (instanceId, embedding, chunkId, kbId, originalName)
                VALUES (CAST(? AS INTEGER), ?, CAST(? AS INTEGER), CAST(? AS INTEGER), ?)
            `);
            stmt.run(instanceId, embeddingBuf, chunkId, kbId, originalName);
            return true;
        } catch (error) {
            Logger.error('addChunkToVectorTable error:', error.message);
            return this._addChunkToVectorTableFallback(chunkId, kbId, instanceId, embedding, originalName);
        }
    }

    _addChunkToVectorTableFallback(chunkId, kbId, instanceId, embedding, originalName) {
        try {
            const embeddingVec = new Float32Array(embedding);
            const embeddingBuf = Buffer.from(embeddingVec.buffer);
            const stmt = this.db.prepare(`
                INSERT INTO kb_chunks_vec (instanceId, embedding, chunkId, kbId, originalName)
                VALUES (CAST(? AS INTEGER), ?, CAST(? AS INTEGER), CAST(? AS INTEGER), ?)
            `);
            stmt.run(instanceId, embeddingBuf, chunkId, kbId, originalName);
            return true;
        } catch (error) {
            Logger.error('addChunkToVectorTable fallback error:', error.message);
            return false;
        }
    }

    getDocumentChunks(instanceId, kbId) {
        return this.all(`
            SELECT c.id, c.chunkIndex, c.text, c.section
            FROM kb_chunks c
            JOIN knowledge_base k ON c.kbId = k.id
            WHERE k.instanceId = ? AND c.kbId = ? AND k.isCurrent = 1
            ORDER BY c.chunkIndex ASC
        `, [instanceId, kbId]);
    }

    logRAGSearch(instanceId, query, searchType, resultsCount, topScore, avgScore, responseTimeMs, wasUsedByAI = false) {
        const result = this.run(`
            INSERT INTO rag_search_log (instanceId, query, searchType, resultsCount, topScore, avgScore, responseTimeMs, wasUsedByAI)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, [instanceId, query.substring(0, 500), searchType, resultsCount, topScore, avgScore, responseTimeMs, wasUsedByAI ? 1 : 0]);
        return result?.lastInsertRowid || null;
    }

    getRAGSearchAnalytics(instanceId) {
        try {
            const totalSearches = this.all(
                'SELECT COUNT(*) as cnt FROM rag_search_log WHERE instanceId = ?',
                [instanceId]
            )[0]?.cnt || 0;

            const avgResponseTime = this.all(
                'SELECT AVG(responseTimeMs) as avg FROM rag_search_log WHERE instanceId = ?',
                [instanceId]
            )[0]?.avg || 0;

            const aiUsedCount = this.all(
                'SELECT COUNT(*) as cnt FROM rag_search_log WHERE instanceId = ? AND wasUsedByAI = 1',
                [instanceId]
            )[0]?.cnt || 0;

            const topQueries = this.all(`
                SELECT query, COUNT(*) as count, AVG(topScore) as avgScore
                FROM rag_search_log
                WHERE instanceId = ?
                GROUP BY query
                ORDER BY count DESC
                LIMIT 10
            `, [instanceId]);

            const recentSearches = this.all(`
                SELECT query, searchType, resultsCount, topScore, responseTimeMs, wasUsedByAI, createdAt
                FROM rag_search_log
                WHERE instanceId = ?
                ORDER BY createdAt DESC
                LIMIT 20
            `, [instanceId]);

            const searchesByDay = this.all(`
                SELECT DATE(createdAt) as date, COUNT(*) as count, AVG(avgScore) as avgScore
                FROM rag_search_log
                WHERE instanceId = ? AND createdAt >= datetime('now', '-30 days')
                GROUP BY DATE(createdAt)
                ORDER BY date DESC
            `, [instanceId]);

            return {
                totalSearches,
                aiUsedCount,
                aiUseRate: totalSearches > 0 ? Math.round((aiUsedCount / totalSearches) * 100) : 0,
                avgResponseTime: Math.round(avgResponseTime),
                topQueries,
                recentSearches,
                searchesByDay
            };
        } catch (e) {
            return {
                totalSearches: 0,
                aiUsedCount: 0,
                aiUseRate: 0,
                avgResponseTime: 0,
                topQueries: [],
                recentSearches: [],
                searchesByDay: []
            };
        }
    }

    ensureVectorTable(dim) {
        try {
            const existingDim = this.getVectorTableDimensions();
            if (existingDim > 0) {
                if (existingDim === dim) {
                    return true;
                }
                Logger.info(`kb_chunks_vec dimension mismatch (DB=${existingDim}, need=${dim}), recreating...`);
                return this.recreateVectorTable(dim);
            }
            return this.recreateVectorTable(dim);
        } catch (e) {
            Logger.error('ensureVectorTable error:', e.message);
            return false;
        }
    }

    recreateVectorTable(newDim) {
        try {
            this.db.exec('DROP TABLE IF EXISTS kb_chunks_vec');
            this.db.exec(`
                CREATE VIRTUAL TABLE kb_chunks_vec USING vec0(
                    instanceId INTEGER PARTITION KEY,
                    embedding float[${newDim}],
                    +chunkId INTEGER,
                    +kbId INTEGER,
                    +originalName TEXT
                )
            `);
            Logger.success(`kb_chunks_vec recreated with float[${newDim}]`);
            return true;
        } catch (error) {
            Logger.error('recreateVectorTable error:', error.message);
            return false;
        }
    }

    // --- PAYMENTS (YooKassa) ---
    async createPayment(paymentId, instanceId, chatId, amount, description, status = 'pending') {
        const stmt = this.db.prepare('INSERT INTO payments (paymentId, instanceId, chatId, amount, status, description) VALUES (?, ?, ?, ?, ?, ?)');
        stmt.run(paymentId, instanceId, chatId, amount, status, description);
        return paymentId;
    }

    async updatePaymentStatus(paymentId, status) {
        return this.run('UPDATE payments SET status = ? WHERE paymentId = ?', [status, paymentId]);
    }

    async getPayment(paymentId) {
        return this.get('SELECT * FROM payments WHERE paymentId = ?', [paymentId]);
    }

    async getPaymentsByInstance(instanceId) {
        return this.all('SELECT * FROM payments WHERE instanceId = ? ORDER BY createdAt DESC', [instanceId]);
    }

    // --- Lead Deletion ---
    async deleteLead(instanceId, chatId) {
        // Delete all related data in correct order (due to foreign keys)
        this.run('DELETE FROM trigger_log WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        this.run('DELETE FROM client_sequences WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        this.run('DELETE FROM optimal_contact_times WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        this.run('DELETE FROM client_profiles WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        this.run('DELETE FROM lead_status_history WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        this.run('DELETE FROM messages WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);
        this.run('DELETE FROM clients WHERE instanceId = ? AND chatId = ?', [instanceId, chatId]);

        Logger.info(`[DB] Lead deleted: instanceId=${instanceId}, chatId=${chatId}`);
    }
}

module.exports = new DatabaseService();
