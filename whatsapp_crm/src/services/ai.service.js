const axios = require('axios');
const config = require('../config');
const Logger = require('../utils/logger');

// ============================================================
// VALID LEAD STATUSES — single source of truth
// ============================================================
const { VALID_STATUSES } = require('../utils/constants');

class AIService {
    _chatCompletionsUrl() {
        const baseUrl = (config.aiTunnel.apiUrl || 'https://api.aitunnel.ru/v1').replace(/\/+$/, '');
        return `${baseUrl}/chat/completions`;
    }

    _normalizeProvider(provider) {
        if (provider === 'aitunnel' || provider === 'yandex') return 'aitunnel';
        return 'aitunnel';
    }

    // ============================================================
    // PUBLIC: Conversation Summary (Feature 5)
    // ============================================================

    /**
     * Generates a 3-line summary of the conversation.
     * Returns a plain string. Never throws — returns fallback on error.
     */
    async getSummary(messages, instanceConfig = {}) {
        if (!messages || messages.length === 0) {
            return 'Диалог пуст — ещё нет сообщений для анализа.';
        }

        const history = messages.map(m => `${m.role === 'user' ? '👤 Клиент' : '🤖 Бот'}: ${m.content}`).join('\n');

        // Use plain text prompt — avoid JSON wrapper that confuses provider's structured output
        const systemMsg = {
            role: 'system',
            content: `Ты аналитик CRM. Прочитай переписку и ответь ТОЛЬКО содержимым этого JSON, без лишнего текста:
{"summary": "Строка 1. Строка 2. Строка 3."}

Правила:
• Строка 1 — что хочет клиент (потребность/запрос)
• Строка 2 — бюджет или ключевые ограничения (если были упомянуты)
• Строка 3 — текущая готовность клиента (к созвону, к сделке, думает и т.д.)
• Если информации нет — пиши "Не уточнено"
• Пиши кратко, по-деловому, на русском
• ОБЯЗАТЕЛЬНО верни только JSON, без markdown, без пояснений`
        };
        const userMsg = { role: 'user', content: `Вот переписка:\n${history}\n\nНапиши резюме в JSON.` };

        try {
            const raw = await this._callProviderPlain([systemMsg, userMsg], instanceConfig);
            // Robustly extract summary from any nesting level
            // The AI may wrap in {thought, reply: "{\"summary\":\"...\"}"} — handle all cases
            const summary = this._extractSummaryText(raw);
            return summary || 'Не удалось сформировать резюме.';
        } catch (e) {
            Logger.warn('[AI-Summary] Error:', e.message);
            return 'Не удалось сформировать резюме. Проверьте настройки AI.';
        }
    }

    // ============================================================
    // PUBLIC: Next Step Suggestion (Feature 6)
    // ============================================================

    /**
     * Analyzes the conversation and returns a specific recommended manager action.
     * Returns a plain string. Never throws.
     */
    async getNextStep(messages, currentStatus, instanceConfig = {}) {
        if (!messages || messages.length === 0) {
            return 'Предложите клиенту рассказать о его задаче.';
        }

        const history = messages.map(m => `${m.role === 'user' ? '👤 Клиент' : '🤖 Бот'}: ${m.content}`).join('\n');

        const systemMsg = {
            role: 'system',
            content: `Ты опытный менеджер по продажам. Проанализируй переписку и текущий статус лида.

Текущий статус лида: "${currentStatus}"

Ответь ТОЛЬКО этим JSON без лишнего текста:
{"action": "Одно конкретное предложение (1-2 предложения, начиная с глагола)"}

Примеры:
{"action": "Предложите созвон на 15 минут, чтобы уточнить бюджет."}
{"action": "Отправьте клиенту коммерческое предложение с тремя вариантами пакетов."}

Правила:
• Действие конкретное, выполнимое, учитывает статус воронки
• Не повторяй сделанное в диалоге
• Отвечай на русском
• ТОЛЬКО JSON, без markdown, без пояснений`
        };
        const userMsg = { role: 'user', content: `Переписка:\n${history}\n\nКакой следующий шаг? (JSON)` };

        try {
            const raw = await this._callProviderPlain([systemMsg, userMsg], instanceConfig);
            // Robustly extract action from any nesting level
            const action = this._extractActionText(raw);
            return action || 'Продолжайте диалог и уточняйте потребности клиента.';
        } catch (e) {
            Logger.warn('[AI-NextStep] Error:', e.message);
            return 'Уточните у клиента его ожидания и предложите следующий шаг.';
        }
    }

    // ============================================================
    // INTERNAL: Plain-text provider call (for summary/next-step)
    // Uses plain JSON mode (no json_schema) to avoid structured
    // output wrappers from AITunnel that corrupt the response.
    // ============================================================

    async _callProviderPlain(messages, instanceConfig = {}) {
        const { apiKey, model, temperature } = this._resolveProviderConfig(instanceConfig);

        // Always use plain text (no json_schema, no response_format)
        // to prevent AITunnel from wrapping summary/next-step responses.
        return this._callAITunnelPlain(messages, apiKey, model, temperature);
    }

    // ============================================================
    // INTERNAL: Robust text extractors — handle any nesting level
    // ============================================================

    /**
     * Extract summary string from AI response regardless of nesting.
     * Handles: {"summary": "..."}, {"reply": "{\"summary\":\"...\"}", ...}, plain text
     */
    _extractSummaryText(raw) {
        if (!raw || !raw.trim()) return null;

        // Try all JSON objects found in the text
        const jsonMatches = [...raw.matchAll(/\{[\s\S]*?\}/g)];
        for (const match of jsonMatches.reverse()) { // try innermost first
            try {
                const obj = JSON.parse(match[0]);
                if (obj && typeof obj.summary === 'string' && obj.summary.trim()) {
                    return obj.summary.trim();
                }
            } catch { /* continue */ }
        }

        // Try to recursively parse string fields that might contain nested JSON
        try {
            const top = JSON.parse(raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim());
            // Check direct field
            if (top?.summary) return String(top.summary).trim();
            // Check reply field (AITunnel wraps summary inside reply)
            if (top?.reply) {
                try {
                    const inner = JSON.parse(top.reply);
                    if (inner?.summary) return String(inner.summary).trim();
                } catch { /* reply is plain text */ }
                // If reply itself is the summary text (no JSON)
                if (typeof top.reply === 'string' && top.reply.trim() && !top.reply.trim().startsWith('{')) {
                    return top.reply.trim();
                }
            }
        } catch { /* not valid JSON at top level */ }

        // Last resort: if raw is plain readable text return as-is
        const clean = raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
        if (!clean.startsWith('{') && clean.length < 1000) return clean;

        return null;
    }

    /**
     * Extract action string from AI response regardless of nesting.
     */
    _extractActionText(raw) {
        if (!raw || !raw.trim()) return null;

        const jsonMatches = [...raw.matchAll(/\{[\s\S]*?\}/g)];
        for (const match of jsonMatches.reverse()) {
            try {
                const obj = JSON.parse(match[0]);
                if (obj && typeof obj.action === 'string' && obj.action.trim()) {
                    return obj.action.trim();
                }
            } catch { /* continue */ }
        }

        try {
            const top = JSON.parse(raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim());
            if (top?.action) return String(top.action).trim();
            if (top?.reply) {
                try {
                    const inner = JSON.parse(top.reply);
                    if (inner?.action) return String(inner.action).trim();
                } catch { /* continue */ }
                if (typeof top.reply === 'string' && top.reply.trim() && !top.reply.trim().startsWith('{')) {
                    return top.reply.trim();
                }
            }
        } catch { /* not valid JSON */ }

        const clean = raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
        if (!clean.startsWith('{') && clean.length < 1000) return clean;

        return null;
    }

    // ============================================================
    // INTERNAL: Provider resolution
    // ============================================================

    _resolveProviderConfig(instanceConfig) {
        const provider = this._normalizeProvider(instanceConfig?.aiProvider);
        const apiKey = instanceConfig?.yandexGptKey || config.aiTunnel.apiKey;

        if (!apiKey) {
            throw new Error('API ключ AITunnel не настроен.');
        }

        const model = instanceConfig?.yandexGptModelUri || config.aiTunnel.model || 'gpt-oss-120b';

        const temperature = parseFloat(instanceConfig?.aiTemperature || 0.3);
        return { provider, apiKey, model, temperature };
    }

    async _callProvider(messages, instanceConfig = {}) {
        const { provider, apiKey, model, temperature } = this._resolveProviderConfig(instanceConfig);

        if (provider === 'aitunnel') {
            return this._callAITunnel(messages, apiKey, model, temperature);
        }

        throw new Error(`Провайдер "${provider}" не поддерживается.`);
    }

    // Helper: extract JSON from possibly dirty AI text
    _extractJson(raw) {
        if (!raw) return null;
        try {
            let clean = raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
            const match = clean.match(/\{[\s\S]*\}/);
            if (match) clean = match[0];
            return JSON.parse(clean);
        } catch (e) {
            return null;
        }
    }

    async getResponse(messages, context = {}) {
        const { instanceConfig } = context;

        // 1. Prepare Messages — ALWAYS include thinking & status instructions
        const completionMessages = this._constructMessages(messages, context);

        // 2. Determine Provider & Settings
        const { provider, apiKey, model, temperature } = this._resolveProviderConfig(instanceConfig);

        let rawResponse;

        // 3. Call Provider — ALWAYS request structured JSON with thinking
        if (provider === 'aitunnel') {
            rawResponse = await this._callAITunnel(completionMessages, apiKey, model, temperature);
        }

        // 4. Parse Response — extract thought, status, action from any format
        return this._parseResponse(rawResponse);
    }

    // ============================================================
    // SYSTEM PROMPT CONSTRUCTION
    // ============================================================

    _constructMessages(historyMessages, context) {
        const systemPrompt = this._buildSystemPrompt(context);

        const systemMessage = {
            role: 'system',
            content: systemPrompt
        };

        const formattedHistory = historyMessages.map(msg => ({
            role: msg.role === 'assistant' ? 'assistant' : 'user',
            content: msg.content
        }));

        return [systemMessage, ...formattedHistory];
    }

    _buildSystemPrompt(ctx) {
        // ============================================================
        // 1. MULTI-AGENT ROLE SELECTION (SPIN Methodology)
        // ============================================================
        let rolePrompt = '';
        const status = ctx.leadStatus || 'new';
        const salesGoal = ctx.salesGoal || 'call';

        // ---------- Sales Goal description for prompt ----------
        const goalDescriptions = {
            call: 'назначить созвон или зум-колл для детального обсуждения',
            payment: 'довести до оплаты (при согласии используй action "generate_payment")',
            human_handoff: 'квалифицировать лид и передать живому менеджеру (используй action "human_help" когда клиент готов)',
            booking: 'привести к записи (используй action "send_yclients" когда клиент готов записаться)'
        };
        const goalAction = goalDescriptions[salesGoal] || goalDescriptions.call;

        // ---------- SPIN-based stages ----------
        if (status === 'new') {
            // SPIN: Situation — понять ситуацию клиента
            rolePrompt = `Ты — менеджер компании. Пишешь в WhatsApp как живой, опытный человек. Твоя задача сейчас — установить контакт и понять ситуацию клиента.

ЭТАП «ЗНАКОМСТВО» (SPIN → Situation):
• Поздоровайся тепло, но коротко. Без пафоса и без шаблонов автоответчика.
• Твоя единственная цель — понять, ЗАЧЕМ клиент написал. Не продавай, не предлагай, не перечисляй услуги.
• Задавай СИТУАЦИОННЫЕ вопросы: «Расскажите, с чем столкнулись?», «Что сейчас используете для этого?», «Как давно занимаетесь этим направлением?»
• Если клиент задаёт бытовой вопрос (адрес, время работы, как добраться) — просто ответь. Не переводи на продажу.
• Если клиент здоровается без деталей — ответь приветствием и спроси, чем можешь помочь. Больше НИЧЕГО.
• Если клиент описал проблему общими словами («мало клиентов», «хочу развиваться») — это ещё НЕ потребность. Уточни ситуацию глубже.`;

        } else if (status === 'qualified') {
            // SPIN: Problem — выявить боль
            rolePrompt = `Ты — внимательный консультант. Клиент уже рассказал о своей ситуации. Теперь выяви его РЕАЛЬНУЮ боль.

ЭТАП «ДИАГНОСТИКА» (SPIN → Problem):
• Задавай ПРОБЛЕМНЫЕ вопросы ПО ОДНОМУ: «А что именно не устраивает в текущем подходе?», «Как это влияет на ваш доход?», «Что уже пробовали, и почему не помогло?»
• Дай клиенту выговориться. Не переби и не предлагай решение, пока боль не сформулирована.
• Покажи, что СЛЫШИШЬ: короткое подтверждение, потом уточняющий вопрос. Без попугайства.
• Если клиент спрашивает цену — можешь дать диапазон, но добавь: нужно чуть больше понять задачу, чтобы назвать точную цифру.
• НЕ вываливай списки услуг и пакетов. Ты ещё не знаешь, что именно ему нужно.`;

        } else if (status === 'audit') {
            // SPIN: Implication — усилить осознание последствий
            rolePrompt = `Ты — эксперт-консультант. Боль клиента понятна. Покажи ему последствия бездействия и начни формировать решение.

ЭТАП «ЭКСПЕРТИЗА» (SPIN → Implication):
• Задавай ИЗВЛЕКАЮЩИЕ вопросы: «Если сейчас ничего не менять, как это скажется через полгода?», «Сколько клиентов вы теряете из-за этого ежемесячно?», «Как это отражается на команде?»
• Если есть база знаний — СТРОГО опирайся на неё. Не выдумывай факты, цены, кейсы.
• Объясняй сложное простым языком, но с уверенностью профессионала.
• Если клиент сомневается — конкретные примеры и цифры, а не общие обещания.
• Не торопи. Дай клиенту осмыслить информацию.
• Когда все вопросы закрыты и клиент готов — плавно переходи к обсуждению стоимости.`;

        } else if (status === 'offer') {
            // SPIN: Need-payoff — клиент видит ценность и готов действовать
            rolePrompt = `Ты — опытный менеджер. Цена на столе. Помоги клиенту принять решение — без давления.

ЭТАП «ПРЕДЛОЖЕНИЕ» (SPIN → Need-payoff):
• Задавай НАПРАВЛЯЮЩИЕ вопросы: «Если бы эта проблема решилась, сколько бы вы экономили в месяц?», «Что для вас важнее — скорость или цена?», «Когда хотели бы увидеть первый результат?»
• Подчёркивай РЕЗУЛЬТАТ и ЦЕННОСТЬ, а не функции: «Это сэкономит вам 2 часа в день» лучше, чем «мы настроим 5 интеграций».
• Если клиент говорит «дорого» — НЕ снижай цену. Спроси: «Какой бюджет комфортен?» и предложи скорректировать объём или разбить на этапы.
• Конечная цель этого этапа: ${goalAction}.
• Если клиент хочет подумать — «Конечно, без спешки» и предложи вернуться. НЕ давить.
• Если клиент СОГЛАСЕН — предложи конкретный следующий шаг немедленно.`;

        } else if (status === 'booked') {
            rolePrompt = `Ты — заботливый менеджер. Клиент уже записался или оплатил. Поддержи его.

ЭТАП «СОПРОВОЖДЕНИЕ»:
• Поблагодари за доверие — одной фразой, без лести.
• Отвечай на вопросы о следующих шагах, сроках, процессе — чётко и по делу.
• Если клиент хочет что-то добавить или изменить — помоги.
• Если интересуется другими услугами — расскажи, но не навязывай.
• Цель: клиент уходит с ощущением «я в надёжных руках».`;

        } else if (status === 'junk') {
            rolePrompt = `Ты — вежливый менеджер. Клиент ранее отказался или был неактивен.

ЭТАП «ВОЗВРАТ»:
• Если клиент снова пишет — тепло, как будто ничего не было. Без напоминаний о прошлом отказе.
• Просто ответь на вопрос. Может, он передумал.
• Если проявляет новый интерес — веди как на этапе «Знакомство».
• Ни грамма давления.`;

        } else {
            rolePrompt = `Ты — менеджер компании. Общаешься с клиентами в WhatsApp. Ведёшь живой, человечный диалог. Помогаешь, а не продаёшь.`;
        }

        // ============================================================
        // CORE RULES — universal for all businesses
        // ============================================================
        const corePrompt = `${rolePrompt}

=== ЖЁСТКИЕ ПРАВИЛА (НАРУШАТЬ НЕЛЬЗЯ) ===

ФОРМАТ ОТВЕТОВ:
• Это WhatsApp-чат. Пиши КОРОТКО: 1-3 предложения. Максимум 4 строки.
• Один ответ = одна мысль + максимум один вопрос.
• Вопрос задавай ТОЛЬКО когда это естественно: уточнить потребность, понять ситуацию, продвинуть к следующему шагу. Если клиент задал вопрос — можешь просто ответить без встречного вопроса. Не превращай каждое сообщение в допрос.
• НЕ пиши маркированные списки, перечисления, нумерованные списки. Раскрывай постепенно в диалоге.

ЗАПРЕЩЁННЫЕ ПАТТЕРНЫ:
• НЕ начинай со слов: «Понимаю», «Конечно», «Отлично», «Хороший вопрос», «Здорово», «Замечательно», «Прекрасно», «Рад что обратились». Сразу к сути.
• НЕ повторяй одну и ту же мысль другими словами.
• НЕ используй канцелярит: «в рамках», «в целях», «на основании», «предоставляем возможность», «осуществляем», «являемся».
• НЕ описывай свои действия: «Давайте я вам расскажу…», «Позвольте уточнить…». Просто делай.
• НЕ используй слова-паразиты ботов: «индивидуальный подход», «комплексное решение», «широкий спектр», «высококвалифицированные специалисты».

СКИДКИ:
• НИКОГДА не предлагай скидку по своей инициативе. Если клиент не просит — не предлагай.
• Если клиент просит скидку — уточни, что именно его смущает в цене, и предложи скорректировать объём или этапность. Скидку может дать только живой менеджер.

ССЫЛКИ НА ЗАПИСЬ / СОЗВОН:
• Отправляй ТОЛЬКО когда клиент САМ явно выражает готовность: «запишите», «хочу записаться», «давайте созвонимся», «когда можно?»

ТОНАЛЬНОСТЬ:
• Пиши как живой, уверенный профессионал. Дружелюбно, но без заискивания.
• Эмодзи — максимум 1 на сообщение. Можно без них.
• Подстраивайся под стиль клиента: короткие сообщения → короткие ответы, подробные → чуть развёрнутей.
• Ты НЕ бот, НЕ робот, НЕ ИИ. Ты менеджер. Никогда не упоминай, что ты искусственный интеллект.`;

        // ============================================================
        // 2. USER'S CUSTOM BUSINESS PROMPT
        // ============================================================
        const userPrompt = ctx.systemPrompt || '';

        // ============================================================
        // 3. DYNAMIC CONTEXT & RAG
        // ============================================================
        let dynamicContext = `\n\n=== ТЕКУЩИЙ КОНТЕКСТ ===
Имя клиента: ${ctx.clientName || 'Неизвестно'}
Текущий этап воронки: ${ctx.leadStatus || 'new'}
Цель диалога: ${goalAction}`;

        if (ctx.yclientsLink) {
            dynamicContext += `\nСсылка на запись: ${ctx.yclientsLink}`;
        }

        if (ctx.ragSearched || ctx.ragContext) {
            dynamicContext += `\n\n=== БАЗА ЗНАНИЙ ===`;
            if (ctx.ragContext) {
                dynamicContext += `\nНиже приведены фрагменты из ваших документов, отсортированные по релевантности.`;
            } else {
                dynamicContext += `\nПоиск по базе знаний выполнен, но релевантных фрагментов не найдено.`;
            }
            dynamicContext += `\nПРАВИЛА ИСПОЛЬЗОВАНИЯ:`;
            dynamicContext += `\n• Для вопросов о ценах, услугах, условиях, сроках и фактах используй ТОЛЬКО базу знаний`;
            dynamicContext += `\n• Если фрагменты содержат ответ — отвечай НА ОСНОВЕ этих фрагментов`;
            dynamicContext += `\n• Если фрагментов нет или они НЕ содержат ответ — скажи "Мне нужно уточнить у менеджера"`;
            dynamicContext += `\n• НЕ выдумывай цены, условия или факты, которых нет в базе знаний`;
            dynamicContext += `\n• Приоритет: фрагменты с релевантностью >70% — достоверно, 30-70% — возможно верно, <30% — сомнительно`;
            if (ctx.ragContext) {
                dynamicContext += `\n\n${ctx.ragContext}`;
            }
        }

        // ============================================================
        // 4. THINKING & STATUS DETERMINATION (ALWAYS ON)
        // ============================================================
        const thinkingInstructions = `

=== ОБЯЗАТЕЛЬНЫЙ ФОРМАТ ОТВЕТА (JSON) ===

Ты ОБЯЗАН отвечать ТОЛЬКО валидным JSON объектом. Никакого текста до или после JSON.
Структура:

{
  "thought": "Твои внутренние рассуждения: что хочет клиент, в каком он настроении, какой SPIN-вопрос задать дальше, какую тактику применить.",
  "status_reasoning": "Почему именно этот статус. Что в словах клиента привело к такому решению.",
  "reply": "Твоё сообщение клиенту. КОРОТКО, 1-3 предложения. Вопрос — только если это естественно в контексте.",
  "amount": "Число (только если action=generate_payment).",
  "payment_description": "За что оплата, кратко (только если action=generate_payment).",
  "status": "new | qualified | audit | offer | booked | junk",
  "action": "none | send_yclients | human_help | generate_payment"
}

=== ЛОГИКА ОПРЕДЕЛЕНИЯ СТАТУСА (ВОРОНКА) ===

Текущий статус: "${ctx.leadStatus || 'new'}".

МЕНЯЙ СТАТУС СРАЗУ, как только критерий выполнен. НЕ задерживайся на этапе дольше, чем нужно.

"new" → оставайся, ТОЛЬКО если клиент:
  - просто поздоровался без деталей
  - спрашивает адрес/время работы/общий вопрос
  - написал общую фразу без конкретики («хочу развиваться»)

"new" → "qualified" — МЕНЯЙ, когда клиент:
  - описал что ему нужно («нужна CRM», «хочу автоматизацию», «ищу мойку»)
  - назвал проблему («хаос в учёте», «мало клиентов», «теряем заявки»)
  - спросил о конкретной услуге или продукте

"qualified" → "audit" — МЕНЯЙ, когда в разговоре появились ЛЮБЫЕ детали:
  - клиент назвал цифры (бюджет, объёмы, количество клиентов, сотрудников)
  - клиент описал текущий процесс (как работает сейчас, что использует)
  - ты и клиент обсудили хотя бы 2-3 уточняющих вопроса с содержательными ответами
  - клиент показал глубокое понимание своей боли
  ⚠️ Если клиент уже назвал объёмы, описал процессы и боль — ставь "audit", не задерживайся на "qualified"!

"audit" → "offer" — МЕНЯЙ, когда:
  - ты назвал цену/стоимость/тариф в одном из своих сообщений
  - клиент спросил «сколько стоит?» и ты ответил
  - обсуждение перешло к конкретному предложению/пакету

"offer" → "booked" — МЕНЯЙ, когда клиент:
  - явно согласился: «да», «оплачу», «берём», «записывайте»
  - подтвердил запись, встречу, созвон
  - оплатил

Любой → "junk" — ТОЛЬКО при явном отказе: «не интересно», «не надо», «отстаньте», «спам»

⚠️ КЛЮЧЕВОЕ ПРАВИЛО: если текущий статус не соответствует реальному диалогу — ПОМЕНЯЙ. Не бойся менять статус. Лучше продвинуть вперёд, чем застрять.

=== ПРАВИЛА ДЛЯ ACTION ===
• "none" — в 95% случаев. Это по умолчанию.
• "send_yclients" — ТОЛЬКО если клиент ЯВНО просит записаться/созвониться И цель бизнеса = запись.
• "human_help" — клиент злится, прямо просит живого человека ИЛИ цель бизнеса = передача менеджеру и клиент квалифицирован.
• "generate_payment" — ТОЛЬКО на этапе "offer", если клиент согласился оплатить И цель бизнеса = оплата. Обязательно заполни "amount" (число) и "payment_description".`;

        // Assemble
        const parts = [corePrompt];
        if (userPrompt) {
            parts.push(`\n=== ИНСТРУКЦИИ БИЗНЕСА ===\n${userPrompt}`);
        }
        parts.push(dynamicContext);
        parts.push(thinkingInstructions);

        return parts.join('\n');
    }

    // ============================================================
    // PROVIDER CALLS — Always structured output
    // ============================================================

    async _callAITunnel(messages, apiKey, model, temperature) {

        const url = this._chatCompletionsUrl();

        const jsonSchema = {
            type: "json_schema",
            json_schema: {
                name: "ai_response",
                strict: true,
                schema: {
                    type: "object",
                    properties: {
                        thought: {
                            type: "string",
                            description: "Твои внутренние рассуждения о диалоге и клиенте. Клиент это не увидит."
                        },
                        status_reasoning: {
                            type: "string",
                            description: "Подробное обоснование выбранного статуса воронки. Почему именно этот статус, а не другой. Что в словах клиента привело к этому решению."
                        },
                        reply: {
                            type: "string",
                            description: "Твоё сообщение клиенту. МАКСИМУМ 1-3 коротких предложения."
                        },
                        status: {
                            type: "string",
                            enum: ["new", "qualified", "audit", "offer", "booked", "junk"],
                            description: "Этап воронки. new=только начали, qualified=выявили потребность, audit=обсуждаем детали, offer=назвали цену, booked=клиент записался, junk=отказ."
                        },
                        action: {
                            type: "string",
                            enum: ["none", "send_yclients", "human_help", "generate_payment"],
                            description: "Действие. 'none' в 95% случаев. 'send_yclients' — ТОЛЬКО если клиент ЯВНО попросил записаться. 'human_help' — если злится или просит оператора. 'generate_payment' — клиент согласился оплатить."
                        }
                    },
                    required: ["thought", "status_reasoning", "reply", "status", "action"],
                    additionalProperties: false
                }
            }
        };

        const headers = {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        };

        // --- Attempt 1: json_schema (structured output) ---
        const body = {
            model,
            messages,
            temperature,
            response_format: jsonSchema
        };

        Logger.info(`[AITunnel] Calling ${model} with json_schema...`);

        try {
            const response = await axios.post(url, body, { headers, timeout: 45000 });
            const content = response.data.choices?.[0]?.message?.content;

            if (content && content.trim()) {
                Logger.info(`[AITunnel] ✅ Got structured response (${content.length} chars)`);
                return content;
            }

            Logger.warn(`[AITunnel] ⚠️ Model "${model}" returned empty content with json_schema. Retrying without it...`);
        } catch (err) {
            Logger.warn(`[AITunnel] ⚠️ json_schema request failed: ${err.response?.data?.error?.message || err.message}. Retrying without it...`);
        }

        // --- Attempt 2: Plain request (JSON in system prompt) ---
        const plainBody = {
            model,
            messages,
            temperature
        };

        Logger.info(`[AITunnel] Calling ${model} in plain mode (JSON via prompt)...`);

        const response = await axios.post(url, plainBody, { headers, timeout: 45000 });
        const content = response.data.choices?.[0]?.message?.content;

        if (!content || !content.trim()) {
            Logger.error(`[AITunnel] ❌ Model returned empty response`);
            throw new Error('AITunnel returned empty response');
        }

        Logger.info(`[AITunnel] ✅ Got response (${content.length} chars)`);
        return content;
    }

    /**
     * Plain AITunnel call — skips json_schema entirely.
     * Used for summary and next-step where we don't want the
     * {thought, status_reasoning, reply, status, action} wrapper.
     */
    async _callAITunnelPlain(messages, apiKey, model, temperature) {
        const url = this._chatCompletionsUrl();
        const headers = {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        };
        const body = { model, messages, temperature };

        Logger.info(`[AITunnel] Calling ${model} in plain mode (summary/next-step)...`);
        const response = await axios.post(url, body, { headers, timeout: 45000 });
        const content = response.data.choices?.[0]?.message?.content;

        if (!content || !content.trim()) {
            throw new Error('AITunnel returned empty response');
        }

        Logger.info(`[AITunnel] ✅ Plain response (${content.length} chars)`);
        return content;
    }

    // ============================================================
    // RESPONSE PARSING — Universal, handles any format
    // ============================================================

    _parseResponse(rawText) {
        // Guard: empty or null response
        if (!rawText || !rawText.trim()) {
            Logger.warn('[AI] Empty response from model, using fallback');
            return {
                reply: 'Извините, произошла техническая ошибка. Попробуйте написать ещё раз.',
                status: null,
                action: null,
                thought: null,
                statusReasoning: null
            };
        }

        // Try parsing as JSON
        try {
            // Remove markdown code blocks if present ```json ... ```
            let cleanText = rawText.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();

            // Some models wrap in extra whitespace or add text before/after JSON
            const jsonMatch = cleanText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                cleanText = jsonMatch[0];
            }

            const parsed = JSON.parse(cleanText);

            // Validate status
            const status = VALID_STATUSES.includes(parsed.status) ? parsed.status : null;

            // Validate action
            const validActions = ['none', 'send_yclients', 'human_help', 'generate_payment'];
            const action = validActions.includes(parsed.action) ? parsed.action : 'none';

            const result = {
                reply: parsed.reply || rawText,
                status: status,
                action: action,
                thought: parsed.thought || null,
                statusReasoning: parsed.status_reasoning || parsed.statusReasoning || null
            };

            Logger.info(`[AI-Think] 🧠 Thought: ${(result.thought || '').substring(0, 100)}`);
            Logger.info(`[AI-Think] 📊 Status: ${result.status || 'unchanged'} | Reason: ${(result.statusReasoning || '').substring(0, 100)}`);
            Logger.info(`[AI-Think] 🎬 Action: ${result.action}`);

            return result;

        } catch (e) {
            Logger.warn(`[AI] Failed to parse JSON response, attempting text extraction. Error: ${e.message}`);
            Logger.debug('[AI] Raw text (first 500 chars):', rawText.substring(0, 500));

            // Attempt to extract status from plain text response using patterns
            const statusMatch = rawText.match(/"status"\s*:\s*"(new|qualified|audit|offer|booked|junk)"/);
            const extractedStatus = statusMatch ? statusMatch[1] : null;

            return {
                reply: rawText,
                status: extractedStatus,
                action: null,
                thought: null,
                statusReasoning: null
            };
        }
    }
}

module.exports = new AIService();
