const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const crypto = require('crypto-js');
const axios = require('axios');
const DB = require('./database.service');
const Logger = require('../utils/logger');
const config = require('../config');
const { buildFtsQueries, normalizeTokens, hasStemmer } = require('../utils/rag-normalizer');

class RAGService {
    constructor() {
        this.chunkSize = 1000;
        this.overlap = 200;
        this.maxFileSize = 20 * 1024 * 1024;
        this.stemmer = hasStemmer;
        this.hydeTimeoutMs = 2500;
        this.rerankTimeoutMs = 3000;

        this.supportedFormats = {
            'application/pdf': 'pdf',
            'text/plain': 'txt',
            'text/csv': 'csv',
            'text/markdown': 'md',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
            'image/png': 'png',
            'image/jpeg': 'jpeg',
            'image/jpg': 'jpg'
        };

        this.embeddingsAvailable = false;
        this.embeddingsInitialized = false;
        this.embeddingDimensions = config.embeddings.dimensions || 0;
        this.vectorSearchAvailable = false;

        this.apiClient = axios.create({
            baseURL: config.embeddings.apiUrl,
            headers: {
                'Authorization': `Bearer ${config.embeddings.apiKey}`,
                'Content-Type': 'application/json'
            },
            timeout: 30000
        });
    }

    async initEmbeddings() {
        if (this.embeddingsInitialized) return;
        try {
            const testResult = await this._generateEmbedding('тест');
            if (testResult && testResult.length > 0) {
                this.embeddingDimensions = testResult.length;
                this.embeddingsAvailable = true;

                if (!config.embeddings.dimensions || config.embeddings.dimensions !== this.embeddingDimensions) {
                    config.embeddings.dimensions = this.embeddingDimensions;
                }

                DB.ensureVectorTable(this.embeddingDimensions);

                Logger.success(`Embeddings enabled (${config.embeddings.model}, ${this.embeddingDimensions}d)`);
            }
        } catch (e) {
            Logger.warn('Embeddings disabled:', e.message);
        } finally {
            this.embeddingsInitialized = true;
            this._checkVectorSearchAvailable();
        }
    }

    _checkVectorSearchAvailable() {
        try {
            const dimensions = DB.getVectorTableDimensions();
            if (dimensions > 0) {
                this.embeddingDimensions = this.embeddingDimensions || dimensions;
                this.vectorSearchAvailable = true;
            }
        } catch (e) {}
    }

    async _generateEmbedding(text) {
        const response = await this.apiClient.post('/embeddings', {
            model: config.embeddings.model,
            input: text
        });
        if (response.data && response.data.data && response.data.data[0]) {
            return response.data.data[0].embedding;
        }
        throw new Error('Invalid embedding response');
    }

    async _generateEmbeddingsBatch(texts) {
        const response = await this.apiClient.post('/embeddings', {
            model: config.embeddings.model,
            input: texts
        });
        if (response.data && response.data.data) {
            return response.data.data
                .sort((a, b) => a.index - b.index)
                .map(d => d.embedding);
        }
        throw new Error('Invalid batch embedding response');
    }

    async _runWithTimeout(taskFactory, timeoutMs, errorMessage) {
        return Promise.race([
            taskFactory(),
            new Promise((_, reject) => {
                setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
            })
        ]);
    }

    _normalizeLowerIsBetter(rawResults, scoreField) {
        if (!rawResults || rawResults.length === 0) return [];

        const values = rawResults.map((result) => Number(result[scoreField] || 0));
        const minValue = Math.min(...values);
        const maxValue = Math.max(...values);

        return rawResults.map((result, index) => {
            const value = values[index];
            const score = maxValue === minValue
                ? 1
                : 1 - ((value - minValue) / (maxValue - minValue));

            return {
                ...result,
                score: Number(score.toFixed(6))
            };
        });
    }

    _buildSearchContext(results) {
        return results.map((result) => {
            const relevance = Math.round((result.combinedScore || result.score || 0) * 100);
            const source = result.originalName || 'unknown';
            const section = result.section ? ` (${result.section})` : '';
            return `[Из документа "${source}"${section}, релевантность ${relevance}%]:\n${result.text}`;
        }).join('\n\n---\n\n');
    }

    async buildConversationContext(instanceId, chatId, lastText = '', options = {}) {
        const k = options.k || 5;
        const messageLimit = options.messageLimit || 3;
        const explicitHistory = Array.isArray(options.history) ? options.history : null;

        let recentUserText = '';

        if (explicitHistory) {
            recentUserText = explicitHistory
                .filter(m => (m.role === 'user' || m.role === 'client') && (m.content || m.text))
                .slice(-messageLimit)
                .map(m => m.content || m.text)
                .join(' ');
        } else if (chatId) {
            const recentMessages = await DB.getRecentMessages(instanceId, chatId, messageLimit);
            recentUserText = recentMessages
                .filter(m => m.role === 'user' && (m.content || m.text))
                .map(m => m.content || m.text)
                .join(' ');
        }

        const query = (recentUserText || lastText || '').trim();
        if (!query) {
            return { query: '', context: '', searched: false };
        }

        const context = await this.search(instanceId, query, k);
        return { query, context, searched: true };
    }

    _emitProgress(onProgress, stage, percent, extra = {}) {
        if (typeof onProgress !== 'function') return;
        try {
            onProgress({ stage, percent, ...extra });
        } catch (error) {
            Logger.warn('RAG progress callback error:', error.message);
        }
    }

    async extractText(buffer, mimeType) {
        try {
            let text = '';

            switch (mimeType) {
                case 'application/pdf': {
                    const pdfData = await pdfParse(buffer);
                    text = pdfData.text;
                    if (!text || text.trim().length < 50) {
                        if (config.rag.ocrEnabled) {
                            try {
                                const OCRService = require('./ocr.service');
                                text = await OCRService.extractTextFromPDF(buffer);
                            } catch (ocrErr) {
                                Logger.warn('OCR fallback failed:', ocrErr.message);
                            }
                        }
                    }
                    break;
                }
                case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
                    const result = await mammoth.extractRawText({ buffer });
                    text = result.value;
                    break;
                }
                case 'image/png':
                case 'image/jpeg':
                case 'image/jpg': {
                    if (config.rag.ocrEnabled) {
                        const OCRService = require('./ocr.service');
                        text = await OCRService.extractTextFromImage(buffer);
                    } else {
                        throw new Error('OCR is disabled. Enable OCR_ENABLED to process images.');
                    }
                    break;
                }
                case 'text/plain':
                case 'text/csv':
                case 'text/markdown':
                    text = buffer.toString('utf8');
                    break;
                default:
                    text = buffer.toString('utf8');
                    if (!text.trim()) {
                        throw new Error(`Unsupported file type: ${mimeType}`);
                    }
            }

            text = text.replace(/\r\n/g, '\n')
                       .replace(/\n{3,}/g, '\n\n')
                       .replace(/[ \t]+/g, ' ')
                       .trim();

            if (!text || text.length < 50) {
                throw new Error('Document is empty or too short. Minimum 50 characters required.');
            }

            return text;
        } catch (error) {
            Logger.error(`Text extraction failed for ${mimeType}:`, error);
            throw new Error(`Failed to extract text: ${error.message}`);
        }
    }

    calculateContentHash(text) {
        return crypto.MD5(text).toString();
    }

    smartChunk(text, originalName) {
        const chunks = [];
        const paragraphs = text.split(/\n\n+/).filter(p => p.trim().length > 0);

        let currentChunk = '';
        let chunkIndex = 0;
        let currentSection = 'Introduction';
        let lastChunkTail = '';

        for (const paragraph of paragraphs) {
            const trimmedParagraph = paragraph.trim();

            const headerMatch = trimmedParagraph.match(/^(#{1,3}\s+.+|[A-ZА-ЯЁ]{3,}\s*[.:])/);
            if (headerMatch) {
                if (currentChunk.trim().length > 20) {
                    chunks.push({
                        text: currentChunk.trim(),
                        chunkIndex: chunkIndex++,
                        section: currentSection
                    });
                    lastChunkTail = currentChunk.slice(-this.overlap);
                }
                currentSection = trimmedParagraph.replace(/^#{1,3}\s+/, '').trim();
                currentChunk = lastChunkTail ? lastChunkTail + '\n\n' + trimmedParagraph + '\n\n' : trimmedParagraph + '\n\n';
                continue;
            }

            if ((currentChunk + '\n\n' + trimmedParagraph).length > this.chunkSize) {
                if (currentChunk.trim().length > 20) {
                    chunks.push({
                        text: currentChunk.trim(),
                        chunkIndex: chunkIndex++,
                        section: currentSection
                    });
                    lastChunkTail = currentChunk.slice(-this.overlap);
                }

                const sentences = trimmedParagraph.match(/[^.!?]+[.!?]+/g) || [trimmedParagraph];
                let subChunk = lastChunkTail ? lastChunkTail + '\n\n' : '';
                for (const sentence of sentences) {
                    if ((subChunk + sentence).length > this.chunkSize) {
                        if (subChunk.trim().length > 20) {
                            chunks.push({
                                text: subChunk.trim(),
                                chunkIndex: chunkIndex++,
                                section: currentSection
                            });
                            lastChunkTail = subChunk.slice(-this.overlap);
                        }
                        subChunk = lastChunkTail + sentence;
                    } else {
                        subChunk += sentence;
                    }
                }
                currentChunk = subChunk;
            } else {
                currentChunk += (currentChunk ? '\n\n' : '') + trimmedParagraph;
            }
        }

        if (currentChunk.trim().length > 20) {
            chunks.push({
                text: currentChunk.trim(),
                chunkIndex: chunkIndex,
                section: currentSection
            });
        }

        Logger.info(`Smart chunking: ${chunks.length} chunks from ${originalName} (avg size: ${Math.round(chunks.reduce((sum, c) => sum + c.text.length, 0) / Math.max(chunks.length, 1))} chars)`);
        return chunks;
    }

    async generateEmbeddings(chunks, instanceId) {
        await this.initEmbeddings();

        if (!this.embeddingsAvailable) {
            Logger.warn('Embeddings not available, skipping vector generation');
            return chunks.map(c => ({ ...c, embedding: null }));
        }

        const CacheService = require('./cache.service');
        const startTime = Date.now();
        const BATCH_SIZE = 20;
        const MAX_CONCURRENT = 3;
        const embeddings = new Array(chunks.length).fill(null);

        Logger.info(`Generating embeddings for ${chunks.length} chunks (batch=${BATCH_SIZE}, concurrency=${MAX_CONCURRENT})...`);

        const uncachedIndices = [];
        const uncachedTexts = [];

        for (let i = 0; i < chunks.length; i++) {
            const cacheKey = crypto.MD5(chunks[i].text).toString();
            try {
                const cached = await CacheService.getEmbedding(cacheKey);
                if (cached) {
                    embeddings[i] = cached;
                    continue;
                }
            } catch (e) { }

            uncachedIndices.push(i);
            uncachedTexts.push(chunks[i].text);
        }

        if (uncachedTexts.length > 0) {
            const batches = [];
            for (let i = 0; i < uncachedTexts.length; i += BATCH_SIZE) {
                batches.push({
                    indices: uncachedIndices.slice(i, i + BATCH_SIZE),
                    texts: uncachedTexts.slice(i, i + BATCH_SIZE)
                });
            }

            const executing = new Set();
            for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
                const batch = batches[batchIdx];
                const task = (async () => {
                    try {
                        let batchResults;
                        if (batch.texts.length === 1) {
                            const single = await this._generateEmbedding(batch.texts[0]);
                            batchResults = [single];
                        } else {
                            batchResults = await this._generateEmbeddingsBatch(batch.texts);
                        }
                        for (let j = 0; j < batch.indices.length; j++) {
                            const idx = batch.indices[j];
                            embeddings[idx] = batchResults[j];
                            const cacheKey = crypto.MD5(chunks[idx].text).toString();
                            try {
                                await CacheService.setEmbedding(cacheKey, batchResults[j]);
                            } catch (e) { }
                        }
                    } catch (batchErr) {
                        Logger.warn(`Batch embedding failed, falling back to single: ${batchErr.message}`);
                        for (let j = 0; j < batch.indices.length; j++) {
                            try {
                                const single = await this._generateEmbedding(batch.texts[j]);
                                const idx = batch.indices[j];
                                embeddings[idx] = single;
                                const cacheKey = crypto.MD5(chunks[idx].text).toString();
                                try {
                                    await CacheService.setEmbedding(cacheKey, single);
                                } catch (e) { }
                            } catch (singleErr) {
                                Logger.error(`Single embedding failed for chunk ${batch.indices[j]}:`, singleErr.message);
                            }
                        }
                    }
                    Logger.info(`  Embedding progress: ${Math.round(((batchIdx + 1) / batches.length) * 100)}%`);
                })();

                executing.add(task.then(() => executing.delete(task)));
                if (executing.size >= MAX_CONCURRENT) {
                    await Promise.race([...executing]);
                }
            }
            await Promise.all([...executing]);
        }

        const duration = ((Date.now() - startTime) / 1000).toFixed(2);
        const successCount = embeddings.filter(e => e !== null).length;
        Logger.success(`Generated ${successCount}/${chunks.length} embeddings in ${duration}s`);

        return chunks.map((c, i) => ({ ...c, embedding: embeddings[i] }));
    }

    async _indexDocumentChunks(instanceId, kbId, originalName, chunks, onProgress = null) {
        const storedChunks = DB.getChunksForKnowledgeBase(kbId);
        const chunksWithEmbeddings = await this.generateEmbeddings(storedChunks, instanceId);
        let vectorCount = 0;

        for (let index = 0; index < chunksWithEmbeddings.length; index++) {
            const chunk = chunksWithEmbeddings[index];
            if (!chunk.embedding) continue;

            const added = DB.addChunkToVectorTable(
                chunk.id,
                kbId,
                instanceId,
                chunk.embedding,
                originalName
            );

            if (added) vectorCount++;

            if (chunksWithEmbeddings.length > 0) {
                const progress = 55 + Math.round(((index + 1) / chunksWithEmbeddings.length) * 35);
                this._emitProgress(onProgress, 'embed', progress, {
                    current: index + 1,
                    total: chunksWithEmbeddings.length
                });
            }
        }

        DB.updateKnowledgeBaseStats(kbId, chunks.length, chunks.length > 0 && vectorCount >= chunks.length);
        this._emitProgress(onProgress, 'index', 95, { chunksCount: chunks.length, embeddingsCount: vectorCount });

        return {
            chunksWithEmbeddings,
            vectorCount
        };
    }

    async processDocument(instanceId, buffer, originalName, mimeType, options = {}) {
        const onProgress = options.onProgress;
        try {
            Logger.info(`Processing document: ${originalName} (${mimeType})`);
            this._emitProgress(onProgress, 'extract', 5, { originalName });

            if (buffer.length > this.maxFileSize) {
                throw new Error(`File too large. Maximum size: ${this.maxFileSize / 1024 / 1024}MB`);
            }

            if (!this.supportedFormats[mimeType]) {
                throw new Error(`Unsupported format. Supported: ${Object.keys(this.supportedFormats).join(', ')}`);
            }

            const text = await this.extractText(buffer, mimeType);
            const contentHash = this.calculateContentHash(text);
            this._emitProgress(onProgress, 'extract', 20, { contentLength: text.length });

            const duplicateDoc = DB.getKnowledgeBaseByHash(instanceId, contentHash);
            if (duplicateDoc) {
                Logger.warn(`Duplicate document detected by content hash: ${originalName}`);
                this._emitProgress(onProgress, 'finish', 100, { duplicate: true });
                return {
                    success: false,
                    isDuplicate: true,
                    kbId: duplicateDoc.id,
                    version: duplicateDoc.version,
                    error: 'This document has already been uploaded for this instance. Duplicate detected by content hash.'
                };
            }

            const existingDoc = DB.getCurrentKnowledgeBaseFileByName(instanceId, originalName);

            const chunks = this.smartChunk(text, originalName);
            this._emitProgress(onProgress, 'chunk', 35, { chunksCount: chunks.length });

            if (chunks.length === 0) {
                throw new Error('No valid chunks extracted from document');
            }

            let version = 1;
            if (existingDoc && existingDoc.contentHash !== contentHash) {
                const prevVersion = DB.get(
                    'SELECT MAX(version) as maxVer FROM knowledge_base WHERE instanceId = ? AND originalName = ?',
                    [instanceId, originalName]
                );
                version = (prevVersion?.maxVer || 0) + 1;
                DB.run('UPDATE knowledge_base SET isCurrent = 0 WHERE instanceId = ? AND originalName = ? AND isCurrent = 1', [instanceId, originalName]);
            }

            const filename = `${Date.now()}_${originalName}`;
            const kbId = DB.addKnowledgeBaseFile(
                instanceId,
                filename,
                originalName,
                contentHash,
                mimeType,
                buffer.length,
                version
            );

            if (!kbId) {
                throw new Error('Failed to save document metadata (duplicate or DB error)');
            }

            DB.addKnowledgeBaseChunks(kbId, chunks);
            this._emitProgress(onProgress, 'save', 50, { kbId, version });

            const { vectorCount } = await this._indexDocumentChunks(instanceId, kbId, originalName, chunks, onProgress);
            this._emitProgress(onProgress, 'finish', 100, { kbId, version, chunksCount: chunks.length, embeddingsCount: vectorCount });

            Logger.success(`Document ${originalName} v${version} processed: ${chunks.length} chunks, ${vectorCount} embeddings`);

            return {
                success: true,
                kbId,
                chunksCount: chunks.length,
                embeddingsCount: vectorCount,
                isDuplicate: false,
                version
            };

        } catch (error) {
            Logger.error(`Error processing document ${originalName}:`, error);
            this._emitProgress(onProgress, 'error', 100, { error: error.message });
            return {
                success: false,
                error: error.message
            };
        }
    }

    async searchKeyword(instanceId, query, k = 5) {
        try {
            const { tokens, primary, fallback } = buildFtsQueries(query);
            if (tokens.length === 0) return [];

            let results = DB.searchChunksByFTS5(instanceId, primary, k * 2);
            if (results.length === 0 && fallback && fallback !== primary) {
                results = DB.searchChunksByFTS5(instanceId, fallback, k * 2);
            }

            return this._normalizeLowerIsBetter(results, 'rawRank')
                .slice(0, k)
                .map((result) => ({
                    ...result,
                    searchType: 'keyword'
                }));
        } catch (error) {
            Logger.error('Error in keyword search (FTS5):', error);
            if (this.stemmer) {
                return this._searchKeywordFallback(instanceId, query, k);
            }
            return [];
        }
    }

    async _searchKeywordFallback(instanceId, query, k = 5) {
        try {
            const chunks = DB.getKnowledgeBaseChunks(instanceId);
            if (!chunks || chunks.length === 0) return [];

            const queryTokens = normalizeTokens(query);

            if (queryTokens.length === 0) return [];

            const documentFrequencies = {};
            const chunkTokensList = chunks.map(c => {
                const tokens = normalizeTokens(c.text);
                const uniqueTokens = new Set(tokens);
                uniqueTokens.forEach(t => {
                    documentFrequencies[t] = (documentFrequencies[t] || 0) + 1;
                });
                return tokens;
            });

            const N = chunks.length;
            const scoredChunks = chunks.map((chunk, index) => {
                const tokens = chunkTokensList[index];
                let score = 0;
                queryTokens.forEach(qToken => {
                    const tf = tokens.filter(t => t === qToken).length;
                    if (tf > 0) {
                        const df = documentFrequencies[qToken] || 1;
                        const idf = Math.log(1 + N / df);
                        score += tf * idf;
                    }
                });
                return { ...chunk, score, searchType: 'keyword' };
            });

            return scoredChunks
                .filter(c => c.score > 0)
                .sort((a, b) => b.score - a.score)
                .slice(0, k);
        } catch (error) {
            Logger.error('Error in keyword fallback search:', error);
            return [];
        }
    }

    async searchVector(instanceId, query, k = 5) {
        try {
            await this.initEmbeddings();

            if (!this.embeddingsAvailable || !this.vectorSearchAvailable) {
                Logger.warn('Vector search not available, falling back to keyword search');
                return this.searchKeyword(instanceId, query, k);
            }

            let searchQuery = query;
            if (config.rag.hydeEnabled) {
                try {
                    searchQuery = await this._runWithTimeout(
                        () => this.transformQuery(query, instanceId),
                        this.hydeTimeoutMs,
                        'HyDE timeout'
                    ) || query;
                } catch (e) {
                    Logger.warn('HyDE failed, using original query:', e.message);
                }
            }

            const queryEmbedding = await this._generateEmbedding(searchQuery);
            const vectorResults = DB.searchChunksByVector(instanceId, queryEmbedding, k);

            if (vectorResults.length === 0) return [];

            return this._normalizeLowerIsBetter(vectorResults, 'distance')
                .map((result) => ({
                    ...result,
                    searchType: 'vector'
                }));

        } catch (error) {
            Logger.error('Error in vector search:', error);
            return this.searchKeyword(instanceId, query, k);
        }
    }

    async searchHybrid(instanceId, query, k = 5) {
        try {
            const weights = this._calculateWeights(query);

            const keywordResults = await this.searchKeyword(instanceId, query, k * 2);
            const vectorResults = await this.searchVector(instanceId, query, k * 2);

            const combinedMap = new Map();

            const maxKeywordScore = keywordResults.length > 0
                ? Math.max(...keywordResults.map(r => r.score || 0))
                : 1;

            keywordResults.forEach(r => {
                const normalizedTfidf = (r.score || 0) / maxKeywordScore;
                combinedMap.set(r.id, {
                    ...r,
                    keywordScore: normalizedTfidf,
                    vectorScore: 0,
                    combinedScore: weights.keyword * normalizedTfidf,
                    searchType: 'hybrid'
                });
            });

            vectorResults.forEach(r => {
                const normalizedVec = r.score || 0;
                if (combinedMap.has(r.id)) {
                    const existing = combinedMap.get(r.id);
                    existing.vectorScore = normalizedVec;
                    existing.combinedScore += weights.vector * normalizedVec;
                } else {
                    combinedMap.set(r.id, {
                        ...r,
                        keywordScore: 0,
                        vectorScore: normalizedVec,
                        combinedScore: weights.vector * normalizedVec,
                        searchType: 'hybrid'
                    });
                }
            });

            let results = Array.from(combinedMap.values())
                .sort((a, b) => (
                    (b.combinedScore - a.combinedScore) ||
                    ((b.vectorScore || 0) - (a.vectorScore || 0)) ||
                    ((b.keywordScore || 0) - (a.keywordScore || 0)) ||
                    ((a.id || 0) - (b.id || 0))
                ))
                .slice(0, k);

            if (config.cohere.rerankingEnabled && config.cohere.apiKey && results.length > 0) {
                try {
                    const RerankerService = require('./reranker.service');
                    const reranked = await this._runWithTimeout(
                        () => RerankerService.rerank(
                            query,
                            results.map(r => r.text),
                            k
                        ),
                        this.rerankTimeoutMs,
                        'Rerank timeout'
                    );
                    results = reranked.map(rr => {
                        const original = results[rr.index];
                        return {
                            ...original,
                            combinedScore: rr.relevance_score,
                            reranked: true
                        };
                    });
                } catch (rerankErr) {
                    Logger.warn('Reranking failed, using hybrid scores:', rerankErr.message);
                }
            }

            return results;
        } catch (error) {
            Logger.error('Error in hybrid search:', error);
            return this.searchKeyword(instanceId, query, k);
        }
    }

    _calculateWeights(query) {
        const queryLength = query.split(/\s+/).length;
        const hasSpecialChars = /[^\w\sа-яё]/i.test(query);
        const hasNumbers = /\d/.test(query);

        if (hasNumbers || hasSpecialChars || queryLength <= 3) {
            return { keyword: 0.6, vector: 0.4 };
        }
        return { keyword: 0.3, vector: 0.7 };
    }

    async transformQuery(query, instanceId) {
        try {
            const AIService = require('./ai.service');
            const instance = await DB.getInstance(instanceId);
            if (!instance) return null;

            const hydePrompt = [
                { role: 'system', content: 'Напиши краткий ответ на вопрос (2-3 предложения). Это для поисковой системы, пиши фактами из контекста бизнеса.' },
                { role: 'user', content: query }
            ];

            const hypotheticalAnswer = await AIService._callProviderPlain(hydePrompt, instance);
            return hypotheticalAnswer || null;
        } catch (e) {
            Logger.warn('HyDE transformQuery error:', e.message);
            return null;
        }
    }

    async runSearchPipeline(instanceId, query, options = {}) {
        const {
            k = 5,
            searchType = 'hybrid',
            applyThreshold = false,
            usedByAI = false
        } = options;

        const startTime = Date.now();
        let results;
        if (searchType === 'vector') {
            results = await this.searchVector(instanceId, query, k);
        } else if (searchType === 'keyword') {
            results = await this.searchKeyword(instanceId, query, k);
        } else {
            results = await this.searchHybrid(instanceId, query, k);
        }

        const responseTimeMs = Date.now() - startTime;
        const effectiveResults = applyThreshold
            ? results.filter((result) => (result.combinedScore || result.score || 0) >= config.rag.minConfidence)
            : results;

        const avgScore = effectiveResults.length > 0
            ? effectiveResults.reduce((sum, result) => sum + (result.combinedScore || result.score || 0), 0) / effectiveResults.length
            : 0;
        const topScore = effectiveResults[0]?.combinedScore || effectiveResults[0]?.score || 0;
        this._logSearch(instanceId, query, searchType, effectiveResults.length, topScore, avgScore, responseTimeMs, usedByAI && effectiveResults.length > 0);

        return {
            searchType,
            responseTimeMs,
            results,
            effectiveResults
        };
    }

    async search(instanceId, query, k = 3) {
        const { effectiveResults } = await this.runSearchPipeline(instanceId, query, {
            k,
            searchType: 'hybrid',
            applyThreshold: true,
            usedByAI: true
        });

        if (effectiveResults.length === 0) {
            return '';
        }

        return this._buildSearchContext(effectiveResults);
    }

    _logSearch(instanceId, query, searchType, resultsCount, topScore, avgScore, responseTimeMs, wasUsedByAI = false) {
        try {
            DB.logRAGSearch(instanceId, query, searchType, resultsCount, topScore, avgScore, responseTimeMs, wasUsedByAI);
        } catch (e) { }
    }

    stemTokens(tokens) {
        if (!Array.isArray(tokens) || tokens.length === 0) return [];
        return normalizeTokens(tokens.join(' '));
    }

    async rebuildEmbeddings(instanceId) {
        try {
            Logger.info(`Rebuilding embeddings for instance ${instanceId}...`);

            const chunks = DB.getChunksForRebuild(instanceId);

            if (chunks.length === 0) {
                return { success: true, rebuilt: 0, message: 'No chunks to rebuild' };
            }

            try {
                DB.run(`
                    DELETE FROM kb_chunks_vec
                    WHERE chunkId IN (
                        SELECT c.id
                        FROM kb_chunks c
                        JOIN knowledge_base k ON k.id = c.kbId
                        WHERE k.instanceId = ? AND k.isCurrent = 1
                    )
                `, [instanceId]);
            } catch (error) {
                Logger.warn('Failed to clear existing instance vectors before rebuild:', error.message);
            }

            const chunksWithEmbeddings = await this.generateEmbeddings(chunks, instanceId);

            let vectorCount = 0;
            for (const chunk of chunksWithEmbeddings) {
                if (chunk.embedding) {
                    const doc = DB.get('SELECT id, originalName, instanceId FROM knowledge_base WHERE id = ?', [chunk.kbId]);
                    if (doc) {
                        const added = DB.addChunkToVectorTable(chunk.id, chunk.kbId, doc.instanceId, chunk.embedding, doc.originalName);
                        if (added) vectorCount++;
                        DB.recalculateKnowledgeBaseStats(chunk.kbId);
                    }
                }
            }

            Logger.success(`Rebuilt ${vectorCount} embeddings for instance ${instanceId}`);
            return { success: true, rebuilt: vectorCount };

        } catch (error) {
            Logger.error('Error rebuilding embeddings:', error);
            return { success: false, error: error.message };
        }
    }

    async migrateEmbeddings(requestedDimensions = 0) {
        try {
            this.embeddingsInitialized = false;
            this.embeddingsAvailable = false;
            await this.initEmbeddings();

            if (!this.embeddingsAvailable || !this.embeddingDimensions) {
                throw new Error('Embeddings provider is not available for migration');
            }

            if (requestedDimensions && Number(requestedDimensions) !== Number(this.embeddingDimensions)) {
                throw new Error(`Requested dimensions ${requestedDimensions} do not match provider output ${this.embeddingDimensions}`);
            }

            const recreated = await DB.recreateVectorTable(this.embeddingDimensions);
            if (!recreated) {
                throw new Error('Failed to recreate vector table');
            }

            const docs = DB.getAllCurrentKnowledgeBaseDocuments();
            let rebuilt = 0;

            for (const doc of docs) {
                const chunks = DB.getChunksForKnowledgeBase(doc.id);
                if (chunks.length === 0) {
                    DB.updateKnowledgeBaseStats(doc.id, 0, false);
                    continue;
                }

                const chunksWithEmbeddings = await this.generateEmbeddings(chunks, doc.instanceId);
                let vectorCount = 0;
                for (const chunk of chunksWithEmbeddings) {
                    if (!chunk.embedding) continue;
                    const added = DB.addChunkToVectorTable(chunk.id, doc.id, doc.instanceId, chunk.embedding, doc.originalName);
                    if (added) {
                        vectorCount++;
                        rebuilt++;
                    }
                }

                DB.updateKnowledgeBaseStats(doc.id, chunks.length, chunks.length > 0 && vectorCount >= chunks.length);
            }

            this._checkVectorSearchAvailable();
            return {
                success: true,
                dimensions: this.embeddingDimensions,
                documentsReindexed: docs.length,
                rebuilt
            };
        } catch (error) {
            Logger.error('Error migrating embeddings:', error);
            return { success: false, error: error.message };
        }
    }

    async getStats(instanceId) {
        const docs = await DB.getKnowledgeBaseFiles(instanceId);
        const totalChunks = DB.all(`
            SELECT COUNT(*) as count FROM kb_chunks c
            JOIN knowledge_base k ON c.kbId = k.id
            WHERE k.instanceId = ? AND k.isCurrent = 1
        `, [instanceId])[0]?.count || 0;

        let chunksWithEmbeddings = 0;
        try {
            chunksWithEmbeddings = DB.all(`
                SELECT COUNT(*) as count FROM kb_chunks_vec v
                JOIN kb_chunks c ON c.id = v.chunkId
                JOIN knowledge_base k ON c.kbId = k.id
                WHERE k.instanceId = ? AND k.isCurrent = 1
            `, [instanceId])[0]?.count || 0;
        } catch (e) {
            chunksWithEmbeddings = totalChunks;
        }

        const searchAnalytics = DB.getRAGSearchAnalytics(instanceId);
        const vectorTableDimensions = DB.getVectorTableDimensions();
        const embeddingDimensions = this.embeddingDimensions || vectorTableDimensions || config.embeddings.dimensions || 0;
        const embeddingsAvailable = this.embeddingsAvailable || (!this.embeddingsInitialized && Boolean(config.embeddings.apiKey));

        return {
            totalDocuments: docs.length,
            totalChunks,
            chunksWithEmbeddings,
            embeddingsCoverage: totalChunks > 0 ? Math.round((chunksWithEmbeddings / totalChunks) * 100) : 0,
            vectorSearchAvailable: this.vectorSearchAvailable || vectorTableDimensions > 0,
            embeddingsAvailable,
            embeddingDimensions,
            searchAnalytics
        };
    }

    async getDocumentChunks(instanceId, kbId) {
        return DB.getDocumentChunks(instanceId, kbId);
    }

    async deleteChunk(instanceId, chunkId) {
        const chunk = DB.deleteChunkById(instanceId, chunkId);
        if (!chunk) {
            throw new Error('Chunk not found for this instance');
        }
        DB.recalculateKnowledgeBaseStats(chunk.kbId);
        return { success: true, kbId: chunk.kbId };
    }

    async updateChunk(instanceId, chunkId, text, section) {
        const chunk = DB.updateChunkContent(instanceId, chunkId, text, section);
        if (!chunk) {
            throw new Error('Chunk not found for this instance');
        }

        try {
            DB.run('DELETE FROM kb_chunks_vec WHERE chunkId = ?', [chunkId]);
        } catch (error) {
            Logger.warn('Failed to clear vector for chunk update:', error.message);
        }

        const [updatedChunk] = await this.generateEmbeddings([{
            id: chunkId,
            kbId: chunk.kbId,
            text,
            section: section || null
        }], instanceId);

        if (updatedChunk?.embedding) {
            DB.addChunkToVectorTable(chunkId, chunk.kbId, instanceId, updatedChunk.embedding, chunk.originalName);
        }

        DB.recalculateKnowledgeBaseStats(chunk.kbId);
        return { success: true, kbId: chunk.kbId };
    }
}

module.exports = new RAGService();
