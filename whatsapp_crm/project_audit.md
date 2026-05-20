# 🔍 Полный аудит проекта WhatsApp AI Assistant

## Сводка

Проект — это CRM-система с AI-ассистентом для WhatsApp (через GREEN-API), с поддержкой Telegram, VK, MAX, Email каналов. Бэкенд на Express + SQLite, фронтенд на Vite + React + TypeScript.

**Обнаружено проблем:** 27 (🔴 критических: 8, 🟠 серьёзных: 11, 🟡 умеренных: 8)

---

## 🔴 КРИТИЧЕСКИЕ ПРОБЛЕМЫ

### 1. Полное отсутствие аутентификации и авторизации

**Файл:** [api.routes.js](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js)

Ни один API-маршрут не требует аутентификации. Любой, кто знает URL сервера, может:
- Удалить все бизнесы и клиентов (`DELETE /api/instances/:id`)
- Читать все переписки (`GET /api/messages/:instanceId/:chatId`)
- Отправлять сообщения от имени бизнеса (`POST /api/clients/:id/:chatId/send-message`)
- Управлять платежами (`POST /api/payments/:id/create`)
- Скачивать все данные клиентов (`GET /api/analytics/export/:instanceId`)

> [!CAUTION]
> Это самая критическая проблема. Любой пользователь интернета может получить полный доступ к CRM, клиентским данным, перепискам и платёжным системам.

---

### 2. API-ключ OpenRouter захардкожен в [.env](file:///c:/Users/user/Desktop/whats%20koord/.env) и коммитится

**Файл:** [.env](file:///c:/Users/user/Desktop/whats%20koord/.env#L2)

```
OPENROUTER_API_KEY=REDACTED
```

Файл [.env](file:///c:/Users/user/Desktop/whats%20koord/.env) лежит в репозитории с реальным API-ключом. Нет `.gitignore`, который бы его исключал.

---

### 3. CORS настроен полностью открыто

**Файл:** [app.js:27](file:///c:/Users/user/Desktop/whats%20koord/src/app.js#L27)

```javascript
this.app.use(cors()); // Разрешает запросы с ЛЮБОГО домена
```

В сочетании с отсутствием аутентификации — любой сайт в интернете может делать запросы к вашему API из браузера пользователя.

---

### 4. YooKassa webhook без верификации подписи

**Файл:** [api.routes.js:1400-1455](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js#L1400-L1455)

Вебхук для обработки платежей **не проверяет** подпись от YooKassa. Любой может отправить поддельный запрос и:
- Пометить платёж как успешный
- Перевести лид в статус «booked»
- Отправить клиенту ложное подтверждение оплаты

```javascript
// Нет никакой проверки IP или подписи
router.post('/payments/webhook', async (req, res) => {
    const event = req.body; // Доверяет телу запроса безоговорочно
```

---

### 5. Нет ограничения на размер тела запроса (body limit)

**Файл:** [app.js:28](file:///c:/Users/user/Desktop/whats%20koord/src/app.js#L28)

```javascript
this.app.use(express.json()); // По умолчанию лимит ~100kb, но нет явного ограничения
```

Для вебхуков и загрузки файлов нет rate-limiting'а. Злоумышленник может отправлять тысячи запросов в секунду, перегружая сервер.

---

### 6. Хранение секретов (API ключей, паролей) в БД открытым текстом

**Файл:** [database.service.js:41-76](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js#L41-L76)

Все API-ключи, токены и пароли хранятся в таблице `instances` в открытом виде:
- `greenApiToken` — токен Green API
- `openRouterKey` — ключ AI провайдера
- `yandexGptKey` — ключ Yandex GPT
- `amoCrmAccessToken` — токен AmoCRM
- `emailSmtpPass` — пароль от почты
- `yookassaSecretKey` — секретный ключ ЮKassa

> [!WARNING]
> При утечке файла БД ([crm_v2.db](file:///c:/Users/user/Desktop/whats%20koord/crm_v2.db)) — все ключи ко всем сервисам компрометируются разом.

---

### 7. SQL-инъекция через прямые вызовы `DB.all()` из роутов

**Файл:** [api.routes.js:520-524](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js#L520-L524)

```javascript
const statusRows = DB.all(
    "SELECT leadStatus, COUNT(*) as count FROM clients WHERE instanceId = ? GROUP BY leadStatus",
    [instanceId]
);
```

Хотя параметризованные запросы используются (что хорошо), есть прямые вызовы синхронного `DB.all()` из роутов — это нарушает слой абстракции. К тому же в `api.routes.js:1467-1474` используется `await DB.all(...)`, хотя метод [all()](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js#35-38) в [database.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js) — **синхронный** (использует `better-sqlite3`).

---

### 8. Отсутствие graceful shutdown

**Файл:** [server.js](file:///c:/Users/user/Desktop/whats%20koord/server.js)

Нет обработки `SIGTERM`/`SIGINT`. При перезапуске:
- SQLite WAL-лог может не синхронизироваться → потеря данных
- Активные sequences/triggers не останавливаются корректно
- Таймеры `setInterval` (6 штук) продолжают работать

---

## 🟠 СЕРЬЁЗНЫЕ ПРОБЛЕМЫ

### 9. Монолитный файл роутов — 1534 строки

**Файл:** [api.routes.js](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js) — **62 КБ**

Все ≈50+ маршрутов в одном файле. Содержит бизнес-логику (форматирование CSV, расчёт аналитики, in-memory кэши `statusCache`, `simulatorState`) прямо в роутах вместо сервисов.

---

### 10. Смешение sync/async — «ложный async»

**Файл:** [database.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js)

Библиотека `better-sqlite3` — **синхронная**. Но почти все методы объявлены как `async`:

```javascript
async getInstances() {
    return this.all('SELECT * FROM instances ORDER BY id ASC'); 
    // this.all() — синхронный вызов, async не нужен
}
```

Это вводит в заблуждение и создаёт лишние Promise-обёртки. При этом в [api.routes.js](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js) некоторые вызовы `DB.all()` делаются **без await** (строки 520, 763-765), что работает только потому, что метод на самом деле синхронный.

---

### 11. Утечки памяти в кэшах без ограничения

**Файл:** [api.routes.js:137-138](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js#L137-L138), [api.routes.js:258](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js#L258)

```javascript
const simulatorState = new Map(); // Без верхнего лимита уборки
const statusCache = new Map();    // Только TTL, без max size
```

`simulatorState` имеет `MAX_SIMULATOR_STATE_SIZE = 1000`, но `statusCache` не ограничен. В `WhatsAppService._stateCache` (whatsapp.service.js:104) размер ограничен до 100 записей, но стратегия удаления — удаление первого элемента (не полноценный LRU).

Также в [YookassaService](file:///c:/Users/user/Desktop/whats%20koord/src/services/yookassa.service.js#6-73) (yookassa.service.js:8) `this.cache` никогда не очищается — при смене ключей ЮKassa инстанса, кэш вернёт старый клиент.

---

### 12. Follow-up SQL с `ORDER BY ... LIMIT` не поддерживается в SQLite

**Файл:** [followup.service.js:109-111](file:///c:/Users/user/Desktop/whats%20koord/src/services/followup.service.js#L109-L111)

```javascript
DB.run(
    `UPDATE messages SET messageType = 'followup' WHERE instanceId = ? AND chatId = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1`,
    [instance.id, client.chatId]
);
```

SQLite **не поддерживает `ORDER BY` и `LIMIT` в `UPDATE`** по умолчанию (нужна компиляция с `SQLITE_ENABLE_UPDATE_DELETE_LIMIT`). Этот запрос может молча обновить случайную строку или выбросить ошибку.

---

### 13. RAG-поиск — примитивный TF-IDF без эмбеддингов

**Файл:** [rag.service.js:67-121](file:///c:/Users/user/Desktop/whats%20koord/src/services/rag.service.js#L67-L121)

Поиск по базе знаний использует простой TF-IDF по ключевым словам. Это:
- Не понимает синонимы
- Не находит семантически похожие фрагменты
- При каждом запросе загружает **ВСЕ чанки** из БД в память

Для серьёзной базы знаний (100+ документов) это будет очень медленно и неточно.

---

### 14. Динамическое ценообразование — захардкоженные правила

**Файл:** [personalization.service.js:216-224](file:///c:/Users/user/Desktop/whats%20koord/src/services/personalization.service.js#L216-L224)

```javascript
if (rule.condition === 'conversionProbability < 30' && profile.conversionProbability < 30) matches = true;
if (rule.condition === "objections includes 'дорого'" && ...) matches = true;
if (rule.condition === 'sentimentScore < 0.3' && ...) matches = true;
```

Правила проверяются через **захардкоженный `if/else`** вместо парсера выражений. Пользователь не может создавать свои условия — только три предзаданных.

---

### 15. Каскадное удаление без транзакции

**Файл:** [database.service.js:668-687](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js#L668-L687)

```javascript
async deleteInstance(id) {
    this.run('DELETE FROM trigger_log WHERE instanceId = ?', [id]);
    this.run('DELETE FROM client_sequences WHERE instanceId = ?', [id]);
    // ... ещё 8 DELETE запросов ...
}
```

8 запросов `DELETE` без транзакции. Если один из средних запросов упадёт — данные останутся в inconsistent-состоянии. То же самое в [deleteLead()](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js#1248-1261) (строки 1249-1257) — 7 DELETE без транзакции.

---

### 16. Папка `prompts/` пустая

**Файл:** [src/prompts/](file:///c:/Users/user/Desktop/whats%20koord/src/prompts)

Директория `prompts/` создана, но пуста. Все промпты захардкожены прямо в [ai.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/ai.service.js) (~200 строк промптов), что делает их невозможными для редактирования без деплоя.

---

### 17. GreenApiService.sendMessage — неверный порядок параметров

**Файл:** [green-api.service.js:69](file:///c:/Users/user/Desktop/whats%20koord/src/services/green-api.service.js#L69) vs [whatsapp.service.js:288-293](file:///c:/Users/user/Desktop/whats%20koord/src/services/whatsapp.service.js#L288-L293)

В `GreenApiService.sendMessage` порядок: [(idInstance, apiToken, apiUrl, chatId, message)](file:///c:/Users/user/Desktop/whats%20koord/src/app.js#17-78)

Но в `WhatsAppService._sendMessage` вызов:
```javascript
await GreenApiService.sendMessage(
    instanceConfig.greenApiInstance,
    instanceConfig.greenApiToken,
    instanceConfig.greenApiUrl,  // <-- это apiUrl
    chatId,
    text
);
```

А в `api.routes.js:1431-1436` (YooKassa confirmation):
```javascript
await GreenApiService.sendMessage(
    instanceConfig.greenApiInstance,
    instanceConfig.greenApiToken,
    chatId,                        // <-- chatId на месте apiUrl!
    confirmMsg,                    // <-- message на месте chatId!
    instanceConfig.greenApiUrl     // <-- apiUrl на месте message!
);
```

> [!CAUTION]
> Подтверждение оплаты YooKassa **НИКОГДА не отправляется корректно**. Параметры перепутаны местами — `chatId` передаётся как `apiUrl`, `message` как `chatId`.

---

### 18. `conversionProbability` — несогласованные масштабы

**Файл:** [personalization.service.js:62](file:///c:/Users/user/Desktop/whats%20koord/src/services/personalization.service.js#L62) vs [api.routes.js:1499](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js#L1499)

AI возвращает `conversionProbability` как число 0-100 (из промпта: «вероятность покупки/записи»). Но в [getDynamicPricing](file:///c:/Users/user/Desktop/whats%20koord/src/services/personalization.service.js#191-242) оно используется как `< 30`, а в forecast:
```javascript
probability: Math.round(probability * 100), // <-- умножает 0-100 на 100 → 0-10000!
weightedValue: Math.round(weighted),         // budget * probability(0-100)
```

---

### 19. Отсутствие валидации `instanceId` как числа

Во многих маршрутах `req.params.instanceId` используется без валидации. Где-то используется `parseInt()`, где-то — нет. Некорректный `instanceId` (например буквы) приведёт к неожиданным SQL-запросам.

---

## 🟡 УМЕРЕННЫЕ ПРОБЛЕМЫ

### 20. Нет тестов

В [package.json](file:///c:/Users/user/Desktop/whats%20koord/package.json) скрипт `test` выполняет `node test-api.js`, но файл `test-api.js` отсутствует. Нет ни одного юнит-теста, интеграционного теста или e2e-теста.

---

### 21. `express.json()` middleware логирует всё тело запроса

**Файл:** [app.js:31-34](file:///c:/Users/user/Desktop/whats%20koord/src/app.js#L31-L34)

```javascript
this.app.use((req, res, next) => {
    const bodySize = req.body ? JSON.stringify(req.body).length : 0;
    Logger.info(`[HTTP] ${req.method} ${req.originalUrl} (body: ${bodySize} bytes, ip: ${req.ip})`);
```

`JSON.stringify(req.body)` на **каждый** запрос — это ненужная нагрузка на CPU и память. Кроме того, если body большой (файл через multer) — это может быть очень дорого.

---

### 22. Catch-all `*` роут отдаёт frontend файл для ЛЮБОГО пути

**Файл:** [app.js:46-48](file:///c:/Users/user/Desktop/whats%20koord/src/app.js#L46-L48)

```javascript
this.app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '../frontend/dist/index.html'));
});
```

Прошедшие мимо API-роуты (опечатки вроде `/api/instnaces`) получат HTML вместо 404 JSON.

---

### 23. [getLeadsForExport()](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js#1168-1195) — N+1 запрос

**Файл:** [database.service.js:1186-1191](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js#L1186-L1191)

```javascript
for (const lead of leads) {
    lead.statusHistory = this.all(
        'SELECT * FROM lead_status_history WHERE instanceId = ? AND chatId = ? ...',
        [instanceId, lead.chatId]
    );
}
```

Для каждого лида выполняется отдельный SQL-запрос. При 1000 лидов — 1001 запрос к БД.

---

### 24. Logger не пишет в файл

**Файл:** [logger.js](file:///c:/Users/user/Desktop/whats%20koord/src/utils/logger.js)

Все логи идут только в `console.log/console.error`. В продакшене нет ротации логов, нет файлового лога, нет structured-logging (JSON).

---

### 25. `node-schedule` объявлен как зависимость, но не используется

**Файл:** [package.json:29](file:///c:/Users/user/Desktop/whats%20koord/package.json#L29)

`node-schedule` в зависимостях, но во всём проекте используются `setInterval()` для планирования задач. Лишняя зависимость.

---

### 26. `web-push` VAPID ключи в [.env](file:///c:/Users/user/Desktop/whats%20koord/.env) — захардкожены

**Файл:** [.env:14-16](file:///c:/Users/user/Desktop/whats%20koord/.env#L14-L16)

VAPID ключи для Push-уведомлений захардкожены и одинаковы для всех окружений. Should be generated per-environment.

---

### 27. RAG — нет поддержки удаления чанков при удалении файла

**Файл:** [database.service.js:1206-1208](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js#L1206-L1208)

```javascript
async deleteKnowledgeBaseFile(id, instanceId) {
    return this.run('DELETE FROM knowledge_base WHERE id = ? AND instanceId = ?', [id, instanceId]);
}
```

При удалении файла из базы знаний **чанки (`kb_chunks`) не удаляются**. Хотя в DDL есть `ON DELETE CASCADE`, оно работает только если `foreign_keys = ON` установлен при каждом подключении — что сделано в [init()](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js#13-26), но может быть пропущено при ручном доступе к БД.

---

## 📊 Сводная таблица

| # | Критичность | Проблема | Файл |
|---|---|---|---|
| 1 | 🔴 Критическая | Нет аутентификации | [api.routes.js](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js) |
| 2 | 🔴 Критическая | API-ключ в [.env](file:///c:/Users/user/Desktop/whats%20koord/.env) в репо | [.env](file:///c:/Users/user/Desktop/whats%20koord/.env) |
| 3 | 🔴 Критическая | Открытый CORS | [app.js](file:///c:/Users/user/Desktop/whats%20koord/src/app.js) |
| 4 | 🔴 Критическая | YooKassa webhook без подписи | [api.routes.js](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js) |
| 5 | 🔴 Критическая | Нет rate-limiting | [app.js](file:///c:/Users/user/Desktop/whats%20koord/src/app.js) |
| 6 | 🔴 Критическая | Секреты в БД открытым текстом | [database.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js) |
| 7 | 🔴 Критическая | Прямые SQL из роутов | [api.routes.js](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js) |
| 8 | 🔴 Критическая | Нет graceful shutdown | [server.js](file:///c:/Users/user/Desktop/whats%20koord/server.js) |
| 9 | 🟠 Серьёзная | Монолитный routes 62KB | [api.routes.js](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js) |
| 10 | 🟠 Серьёзная | Ложный async на sync DB | [database.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js) |
| 11 | 🟠 Серьёзная | Memory leak в кэшах | [api.routes.js](file:///c:/Users/user/Desktop/whats%20koord/src/routes/api.routes.js) |
| 12 | 🟠 Серьёзная | UPDATE + ORDER BY в SQLite | [followup.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/followup.service.js) |
| 13 | 🟠 Серьёзная | Примитивный RAG без эмбеддингов | [rag.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/rag.service.js) |
| 14 | 🟠 Серьёзная | Хардкод правил ценообразования | [personalization.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/personalization.service.js) |
| 15 | 🟠 Серьёзная | DELETE без транзакции | [database.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js) |
| 16 | 🟠 Серьёзная | Промпты захардкожены | [ai.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/ai.service.js) |
| 17 | 🟠 Серьёзная | **Перепутаны параметры sendMessage** | `api.routes.js:1431` |
| 18 | 🟠 Серьёзная | conversionProbability ×100 баг | `api.routes.js:1499` |
| 19 | 🟠 Серьёзная | Нет валидации instanceId | Многие файлы |
| 20 | 🟡 Умеренная | Нет тестов | [package.json](file:///c:/Users/user/Desktop/whats%20koord/package.json) |
| 21 | 🟡 Умеренная | JSON.stringify на каждый реквест | [app.js](file:///c:/Users/user/Desktop/whats%20koord/src/app.js) |
| 22 | 🟡 Умеренная | Catch-all для `*` — нет 404 JSON | [app.js](file:///c:/Users/user/Desktop/whats%20koord/src/app.js) |
| 23 | 🟡 Умеренная | N+1 запрос при экспорте | [database.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js) |
| 24 | 🟡 Умеренная | Logger без файлов | [logger.js](file:///c:/Users/user/Desktop/whats%20koord/src/utils/logger.js) |
| 25 | 🟡 Умеренная | Неиспользуемая зависимость | [package.json](file:///c:/Users/user/Desktop/whats%20koord/package.json) |
| 26 | 🟡 Умеренная | VAPID ключи захардкожены | [.env](file:///c:/Users/user/Desktop/whats%20koord/.env) |
| 27 | 🟡 Умеренная | Чанки не удаляются через API | [database.service.js](file:///c:/Users/user/Desktop/whats%20koord/src/services/database.service.js) |
