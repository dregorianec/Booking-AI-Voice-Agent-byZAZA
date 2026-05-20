require('dotenv').config();

module.exports = {
  port: process.env.PORT || 3000,
  env: process.env.NODE_ENV || 'development',

  aiTunnel: {
    apiKey: process.env.AITUNNEL_API_KEY || process.env.AI_TUNNEL_API_KEY || process.env.YANDEX_GPT_API_KEY || '',
    apiUrl: process.env.AITUNNEL_API_URL || process.env.AI_TUNNEL_API_URL || 'https://api.aitunnel.ru/v1',
    model: process.env.AITUNNEL_MODEL || process.env.AI_TUNNEL_MODEL || process.env.YANDEX_GPT_MODEL_URI || 'gpt-oss-120b',
  },

  embeddings: {
    provider: process.env.EMBEDDINGS_PROVIDER || 'aitunnel',
    apiUrl: process.env.EMBEDDINGS_API_URL || 'https://api.aitunnel.ru/v1',
    apiKey: process.env.EMBEDDINGS_API_KEY || '',
    model: process.env.EMBEDDINGS_MODEL || 'gigachat-embeddings-giga-r',
    dimensions: parseInt(process.env.EMBEDDINGS_DIMENSIONS) || 0,
  },

  cohere: {
    apiKey: process.env.COHERE_API_KEY || '',
    rerankingEnabled: process.env.RERANKING_ENABLED !== 'false',
  },

  rag: {
    minConfidence: parseFloat(process.env.RAG_MIN_CONFIDENCE) || 0.3,
    hydeEnabled: process.env.HYDE_ENABLED !== 'false',
    ocrEnabled: process.env.OCR_ENABLED !== 'false',
  },

  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT) || 6379,
  },
};
