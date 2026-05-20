# План: довести RAG v1 до полностью рабочего и консистентного состояния

## Summary
- Цель: привести текущий RAG-контур к production-ready состоянию на текущем стеке `GigaChat/AITunnel + sqlite-vec + FTS5 + BullMQ + Redis + Cohere`, убрать найденные баги, закрыть обещанный функционал из roadmap и синхронизировать код, UI, тесты и документацию.
- Порядок реализации: сначала корректность retrieval и индексов, затем ingestion/queue/versioning, затем UI/analytics/OCR, затем финальная верификация и перепись документации.
- Принцип: core-path поиска и загрузки должен быть стабильным даже при отказе HyDE, Cohere, Redis, BullMQ или OCR; дополнительные фичи остаются включенными, но работают как fail-fast enhancement, а не как блокер.

## Key Changes
- **Retrieval core:** переделать keyword-ветку на FTS5 по отдельному нормализованному полю `searchText` в `kb_chunks`; `searchText` заполнять русской нормализацией из токенов, stop-words и `PorterStemmerRu`, а FTS-индекс строить на `unicode61` без английского `porter`; это закрывает текущую проблему, где `стрижкой` не находится, а ранжирование загрязняется.
- **FTS scoring:** заменить текущую инвертированную формулу score на корректную нормализацию `bm25/rank`, где лучший hit всегда получает больший итоговый score; сортировка должна быть детерминированной и одинаковой для UI и AI-поиска.
- **Vector scoring:** убрать формулу, завязанную на `sqrt(dim)`, и нормализовать distance относительно текущего result set в диапазон `0..1`; hybrid должен комбинировать уже сопоставимые `keywordScore` и `vectorScore`, а confidence-threshold применять только к итоговому hybrid score.
- **HyDE и rerank:** оставить оба механизма включенными, но сделать их fail-fast с коротким таймаутом и без задержки core search; если HyDE или Cohere недоступны, поиск обязан завершаться без ошибки и без заметной деградации UX.
- **Unified search path:** свести UI search и AI search к одной внутренней функции пайплайна, чтобы scoring, threshold, analytics и fallback-логика были едиными; admin/UI поиск тоже должен логироваться в `rag_search_log`.
- **Chunk lifecycle:** при `updateChunk` пересчитывать `searchText`, FTS-индекс и embedding для измененного чанка; при `deleteChunk` обновлять vector/FTS и `chunkCount/hasEmbeddings` у документа; операции разрешать только после проверки принадлежности чанка нужному `instanceId`.
- **Upload compatibility:** маршрут загрузки должен принимать и `files[]`, и legacy `file`, чтобы не ломать старые скрипты; синхронный и queued path должны возвращать одинаковую терминальную модель результата.
- **Queue/status:** `processDocument` получить progress callback со стадиями `extract -> chunk -> save -> embed -> index -> finish`; worker передает стадии в BullMQ; completed jobs хранить достаточно долго для опроса статуса; `GET upload-status` должен возвращать `state`, `percent`, `stage`, `result`, `error` и валидировать `instanceId`.
- **Duplicate/versioning:** дедупликацию делать по `contentHash + instanceId` независимо от имени файла; при новом контенте с тем же `originalName` создавать новую версию и помечать старую `isCurrent=0`; при удалении текущей версии автоматически поднимать предыдущую последнюю версию в `isCurrent=1`.
- **Rebuild/migration:** `rebuild-embeddings` сделать безопасным instance-scoped reindex текущих документов; `migrate-embeddings` превратить в операционный full-reindex flow: при смене размерности пересоздается `kb_chunks_vec`, затем переиндексируются все current documents; UI этот endpoint не использует автоматически.
- **Stats consistency:** `getStats()` всегда должен корректно возвращать `totalDocuments`, `chunksWithEmbeddings`, `embeddingDimensions`, `vectorSearchAvailable`; cold start не должен показывать ложный `0d`, если векторный контур уже инициализируем.
- **OCR:** оставить OCR для изображений, а PDF OCR довести до реальной реализации; если в окружении нет нужного renderer, это должно честно отражаться в логах и UI как недоступный enhancement, а не как “тихо пустой текст”.
- **Frontend KnowledgeBase:** добавить честное отображение queued uploads с polling, терминальными статусами и ошибками; добавить просмотр истории версий документа; chunk inspector оставить редактируемым, но после редактирования сразу обновлять индексы и статистику.
- **Analytics:** логировать все поиски, отдельно отмечать `wasUsedByAI`, показывать в UI объем запросов, latency, top queries, topScore/avgScore и AI-use rate; поле `clientFeedback` оставить в схеме совместимым, но не делать обязательным для v1 без отдельного UX-потока.
- **Docs/tests:** переписать `RAG_FULL_DOCUMENTATION.md` как актуальное “as built” описание, убрать из него `@xenova/transformers` и `384d`; `RAG_IMPLEMENTATION.md` превратить в короткий status/ops roadmap; заменить сломанный `npm test` на реальный smoke/integration runner и обновить `test-rag.sh` под новый API и новую схему БД.

## Public APIs / Interfaces
- `POST /api/knowledge-base/:instanceId/upload` сохраняет текущий route, но принимает оба формата multipart: `files` и `file`; ответ всегда содержит по каждому файлу либо конечный результат обработки, либо `jobId` для queued режима.
- `GET /api/knowledge-base/:instanceId/upload-status/:jobId` возвращает стабильный terminal-safe payload: `state`, `percent`, `stage`, `result`, `failedReason`.
- `POST /api/knowledge-base/:instanceId/search` остается совместимым по входу, но внутри идет через единый search pipeline и всегда пишет analytics.
- `POST /api/knowledge-base/:instanceId/rebuild-embeddings` получает режим полного instance reindex с безопасным пересбором индексов.
- `POST /api/knowledge-base/:instanceId/migrate-embeddings` остается только как operational endpoint для dimension change + full reindex, без автоматического вызова из UI.
- Внутренний интерфейс `processDocument(instanceId, buffer, originalName, mimeType, options?)` расширяется progress-callback’ом и единым terminal result shape для sync и worker path.

## Test Plan
- Проверить keyword search на русских словоформах: `стрижка`, `стрижки`, `стрижкой`, `доставка`, `доставки`; лучшие чанки должны оставаться вверху и не уступать нерелевантным кускам с почти нулевым FTS rank.
- Проверить vector и hybrid search на одинаковом датасете: score должен быть монотонным, threshold не должен выбрасывать явно релевантные результаты, HyDE/Cohere timeout не должен ломать ответ.
- Проверить upload в обоих режимах: sync и queued; multipart с `file` и с `files`; duplicate, new version, invalid mime, oversized file, job polling до terminal state.
- Проверить chunk edit/delete: после редактирования поиск и vector index должны видеть новый текст, после удаления статистика и результаты поиска должны обновиться.
- Проверить versioning: повторная загрузка того же контента отклоняется как duplicate; новый контент с тем же именем создает `v2`; удаление текущей версии поднимает предыдущую как current.
- Проверить reindex/migration: rebuild для одного instance, full reindex при смене размерности, сохранение работоспособности поиска после пересоздания `kb_chunks_vec`.
- Проверить multi-tenant safety: chunk edit/delete, search и upload-status не должны позволять доступ к данным другого `instanceId`.
- Проверить smoke-команды: `npm test`, обновленный `test-rag.sh` и серверный запуск без Redis/BullMQ/Cohere/HyDE должны проходить с ожидаемыми degraded-but-working fallback’ами.

## Assumptions
- Целевой scope: **Full RAG v1**, а не только hotfix; продвинутые части вроде versioning, OCR, analytics и queue UX входят в этот проход.
- Стек сохраняется текущий; ничего не откатываем обратно на local embeddings или старый TF-IDF.
- REST API и текущая страница KnowledgeBase сохраняются совместимыми по основным маршрутам; новые изменения делаются через безопасное расширение поведения, а не через ломающий redesign.
- SQLite БД мигрируется in-place; единственная допустимая “разрушающая” операция — controlled recreation `kb_chunks_vec` внутри полного reindex flow.
- До следующего изменения провайдера рабочей размерностью embedding считаем auto-detected значение провайдера; по текущей проверке это `2560d`.
