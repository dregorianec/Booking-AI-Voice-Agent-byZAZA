# AVA production technical specification: ML, Backend, Frontend

Дата анализа: 2026-05-19  
Проект: `AVA AI Voice Agent for Asterisk`, локальная рабочая копия `/Users/thefuckingdrugdilla/Desktop/AVA-AI-Voice-Agent-for-Asterisk`  
Цель: вывести текущий прототип AVA в production-ready продукт для бизнесов, где голосовой AI-агент принимает и совершает звонки, использует tools, MCP, RAG, PMS, CRM, WhatsApp CRM и сохраняет управляемость через Admin UI.

Документ фиксирует текущее положение проекта и техническое задание по трем направлениям:

1. ML / AI Runtime
2. Backend / Platform
3. Frontend / Admin UI

## 1. Executive summary

Текущий проект уже не является пустым прототипом. В нем есть рабочая база:

| Слой | Текущее состояние |
|---|---|
| Телефония | Asterisk / FreePBX / ARI / PJSIP интеграция, AI route через `7000`, SIP endpoints для softphone |
| AI runtime | `src/engine.py`, провайдеры Google Live, OpenAI Realtime, Deepgram, ElevenLabs, Local/Hybrid |
| Tool system | `ToolRegistry`, phase-aware tools, aliases, Google adapter, MCP manager |
| MCP | stdio MCP servers: weather, business knowledge, hotel demo PMS/CRM, WhatsApp CRM, aviation ATIS |
| RAG demo | `business_knowledge_mcp_server.py` с in-memory hotel FAQ |
| PMS/CRM demo | `hotel_demo_mcp_server.py` с mock guests/bookings/tasks |
| WhatsApp CRM | отдельный Node/Express сервис `whatsapp_crm`, порт `3010`, SQLite DB |
| Admin UI | FastAPI backend + React frontend на `3003`, страницы dashboard, tools, MCP, providers, contexts, outbound, docker, logs |
| Persistence | SQLite для call history и outbound campaigns |
| Deploy | Docker Compose, `ai_engine` и `local_ai_server` в host network, `admin_ui` и `whatsapp_crm` на отдельных портах |

Главный вывод: продукт можно довести до production без переписывания с нуля, но текущая реализация остается demo/MVP-уровнем в критичных местах: multi-tenant модель, секреты, RAG, реальные PMS/CRM connectors, безопасность Admin UI, проверяемость tool calls, CI/CD, observability и release discipline.

## 2. Production target

AVA должна стать платформой, где бизнес может:

| Возможность | Production-ожидание |
|---|---|
| Подключить номер | Входящие звонки с обычного телефона доходят до AI через Asterisk/SIP trunk |
| Настроить AI-агента | Prompt, greeting, provider, voice, language, fallback rules, business rules |
| Подключить PMS/CRM | Через connector catalog, OAuth/API key/DB read-only, test connection |
| Подключить WhatsApp CRM | Агент читает историю клиента и дает выжимку во время звонка |
| Подключить базу знаний | Документы индексируются в RAG, агент отвечает с учетом политики бизнеса |
| Управлять tools | Allowlist per context, phase, permissions, timeouts, confirmation policy |
| Видеть аудит | Кто позвонил, какой tool вызван, что вернулось, latency, ошибки, summary |
| Запускать outbound | Кампании, leads, timezone, retries, caller ID, результаты |
| Работать безопасно | Tenant isolation, secret refs, PII masking, no raw secrets in logs/UI |

## 3. Current architecture map

```mermaid
flowchart LR
    Phone["Phone / Softphone / SIP trunk"] --> Asterisk["Asterisk / FreePBX"]
    Asterisk --> Engine["ai_engine: src/engine.py"]

    Engine --> Providers["Provider adapters"]
    Providers --> Google["Google Gemini Live"]
    Providers --> OpenAI["OpenAI Realtime"]
    Providers --> Deepgram["Deepgram"]
    Providers --> Eleven["ElevenLabs"]
    Providers --> Local["Local / Hybrid"]

    Engine --> Registry["ToolRegistry"]
    Registry --> Builtin["Built-in telephony tools"]
    Registry --> MCP["MCP manager"]
    Registry --> HTTP["HTTP phase tools"]

    MCP --> Weather["Weather MCP"]
    MCP --> RAGDemo["Business Knowledge MCP"]
    MCP --> HotelDemo["Hotel Demo PMS/CRM MCP"]
    MCP --> WACRMTool["WhatsApp CRM MCP"]

    WACRMTool --> WACRM["whatsapp_crm :3010"]
    Admin["Admin UI :3003"] --> EngineHealth["ai_engine health API :15000"]
    Admin --> Config["config/ai-agent.yaml"]
    Engine --> SQLite["SQLite data/*.db"]
```

## 4. Critical production gaps

Эти пункты нужно закрыть до любого настоящего production pilot.

| Priority | Gap | Why it matters | Required result |
|---|---|---|---|
| P0 | Нет стабильной release boundary между demo/local/server состоянием | Сейчас в repo много локальных изменений и demo-code. Нельзя безопасно выкатывать в прод без baseline. | Отдельная production ветка, changelog, tagged release, rollback plan |
| P0 | Секреты и артефакты рядом с кодом | В repo есть `.env`, SQLite DB, node_modules, странный untracked файл с credential-like содержимым в имени. Это риск утечки. | Secret audit, secret rotation, `.gitignore`, remove generated artifacts, no secrets in filenames/logs |
| P0 | Admin UI имеет доступ к Docker socket | Это фактически root-control plane. Публичный Admin UI опасен. | Закрыть через VPN/mTLS/SSO, Docker socket proxy или убрать прямой socket |
| P0 | Multi-tenant isolation отсутствует как enforced backend model | YAML `businesses` есть, но нет DB-backed tenant boundaries. | Tenant-aware config, secrets, tools, calls, audit checks |
| P0 | Demo PMS/RAG не production | Hotel PMS/CRM и RAG сейчас hardcoded/in-memory/local-demo. | Реальные connectors, ingestion, vector store, audit, failure handling |
| P0 | Tool calls завязаны на provider-specific поведение | Google Live bridge есть, но нужен canonical gateway и тесты на каждый provider. | Единая canonical tool execution layer + provider adapters |
| P1 | Тесты локально не готовы к запуску без setup | В локальном окружении `pytest` отсутствует; `requirements-dev.txt` выглядит поврежденным в одном месте. | Reproducible dev setup, CI, green smoke suite |
| P1 | SQLite подходит для MVP, не для SaaS | Call/outbound/tool data без tenant_id и migration discipline. | Postgres + migrations для production данных |
| P1 | WhatsApp CRM открыт отдельным сервисом без production auth model | Для демо нормально, для production нельзя держать CRM публично без auth/SSO. | Auth, internal network, role-based access, API tokens |
| P1 | Observability недостаточна для коммерческой поддержки | Нужны per-call traces, tool latency, provider disconnect reasons, cost. | Metrics, structured logs, traces, dashboards, alerts |

## 5. Data sources used by the LLM today

Важно разделять: модель сама "не знает" данные бизнеса. Она получает их из prompt/context и через tools.

| Источник | Где сейчас | Статус |
|---|---|---|
| System prompt / context | `config/ai-agent.yaml`, `contexts.*.prompt` | Работает, YAML-based |
| Runtime call variables | `caller_number`, `campaign_id`, `lead_id`, ARI session context | Частично работает |
| Built-in tools | `src/tools/*`, `ToolRegistry` | Работает для telephony/control tools |
| MCP weather | `src/mcp_servers/weather_mcp_server.py` | Demo-ready |
| Business knowledge | `src/mcp_servers/business_knowledge_mcp_server.py` | Demo RAG only, hardcoded docs |
| Hotel PMS/CRM | `src/mcp_servers/hotel_demo_mcp_server.py` | Mock PMS/CRM only |
| WhatsApp CRM | `src/mcp_servers/whatsapp_crm_mcp_server.py` -> `whatsapp_crm` API | Read-only demo integration |
| Google Search | `contexts.demo_google_live.google_builtin_tools.google_search` | Enabled per context, provider-specific |
| Call history | `src/core/call_history.py`, SQLite | Logging/audit; not yet reliable business memory |
| Outbound campaigns | `src/core/outbound_store.py`, SQLite | MVP campaign persistence |

Production rule: any answer about PMS, CRM, WhatsApp, documents, prices, policies, bookings, payments or availability must come from an auditable tool/RAG source, not from prompt memory.

## 6. Workstream 1: ML / AI Runtime

### 6.1 Current state

| Area | Current implementation |
|---|---|
| Providers | Google Live, OpenAI Realtime, Deepgram, ElevenLabs, Local/Hybrid adapters exist |
| Main runtime | `src/engine.py` is large central orchestrator for ARI, call lifecycle, provider, tools, history |
| Google Live | `src/providers/google_live.py` supports Live API setup, function declarations, tool response, `googleSearch`, hangup fallback |
| Tool schema | `src/tools/adapters/google.py` sanitizes schemas for Gemini-compatible function declarations |
| Tool registry | `src/tools/registry.py` supports aliases, allowlists, phases, schemas and execution |
| MCP | `src/mcp/manager.py` starts stdio MCP servers, lists tools, registers wrappers |
| RAG | `business_knowledge_mcp_server.py` is in-memory hotel FAQ, not true vector RAG |
| PMS/CRM | `hotel_demo_mcp_server.py` is mock data and demo task JSONL |
| WhatsApp CRM | read-only MCP tools summarize WhatsApp conversation by HTTP API |
| Voice control | `hangup_call`, transfer/cancel/voicemail/email/calendar tools are configured |
| Local AI | `local_ai_server/` has pluggable STT/TTS/LLM backend support |

### 6.2 What is already strong

| Strength | Why it matters |
|---|---|
| `ToolRegistry` already exists | Do not rewrite tools from zero; extend this center |
| Context allowlist exists | Correct foundation for tenant/context permissions |
| Google Live custom tools are wired | This solves the earlier blocker where Gemini could not call tools |
| MCP abstraction exists | Good base for PMS/CRM/RAG connectors |
| Provider diversity exists | Can build fallback/provider strategy instead of being locked to Gemini |
| Call history stores tool calls | Base for audit and replay |

### 6.3 ML production requirements

#### 6.3.1 Canonical tool gateway

Current issue: provider adapters translate tool schema/execution in different ways. Production needs one canonical tool contract and provider-specific adapters only at the edges.

Required design:

```mermaid
flowchart TD
    Context["Resolved context"] --> Allowlist["Allowed tool list"]
    Allowlist --> Canonical["Canonical Tool Gateway"]
    Canonical --> Policy["Policy checks: tenant, context, phase, confirmation"]
    Policy --> Execute["Execute ToolRegistry tool"]
    Execute --> Sanitize["Result sanitizer"]
    Sanitize --> Audit["ToolRun audit"]
    Sanitize --> Adapter["Provider-specific response adapter"]
    Adapter --> Gemini["Gemini Live"]
    Adapter --> OpenAI["OpenAI Realtime"]
    Adapter --> Deepgram["Deepgram"]
    Adapter --> Eleven["ElevenLabs"]
```

Canonical tool response shape:

```json
{
  "status": "ok|error|denied|needs_confirmation",
  "message": "short voice-safe text",
  "output": {},
  "spoken": "1-3 sentences for the caller",
  "control": {
    "hangup": false,
    "transfer": false,
    "requires_confirmation": false
  },
  "audit": {
    "source": "pms|crm|rag|whatsapp|telephony|web",
    "record_ids": [],
    "latency_ms": 0
  }
}
```

Tasks:

| Priority | Task | Files / components | Acceptance criteria |
|---|---|---|---|
| P0 | Add canonical `ToolExecutionGateway` | `src/tools/gateway.py`, `src/tools/registry.py`, providers | All providers call one gateway; unauthorized tool call rejected before execution |
| P0 | Enforce context allowlist at execution | Gateway + config resolution | Provider hallucinated tool never executes |
| P0 | Add result size caps and voice projection | Gateway sanitizer | Large JSON never goes directly to Gemini Live |
| P0 | Persist every tool run | `src/core/call_history.py` or new `tool_runs` store | Logs contain call_id, tenant/context, tool, args hash, status, latency |
| P1 | Add tool timeout and retry policy | Gateway | Slow PMS/CRM tool returns graceful fallback |
| P1 | Add confirmation policy for writes | Gateway + prompt rules | Booking/payment/write tools require explicit caller confirmation |

#### 6.3.2 Gemini Live production hardening

Current state: `GoogleLiveProvider` has a working but fragile bridge: setup sends context tools, receives function calls, executes tools, returns `toolResponse.functionResponses`.

Required:

| Priority | Requirement | Acceptance criteria |
|---|---|---|
| P0 | Freeze a known-good Gemini Live setup payload | Golden test verifies `functionDeclarations` and optional `googleSearch` |
| P0 | Add per-call setup log without secrets | Logs show `context`, `tools_count`, `google_search_enabled`, provider model |
| P0 | Add disconnect reason diagnostics | For 2-minute drops, logs show websocket close code, provider event, Asterisk hangup cause |
| P0 | Handle farewell and hangup consistently | "До свидания" triggers `hangup_call` or controlled provider close + Asterisk hangup |
| P1 | Support provider fallback | If Gemini unavailable, route to OpenAI/local based on context policy |
| P1 | Add latency budget | First response, barge-in, tool call roundtrip measured |
| P1 | Add audio quality tests | Detect sample rate mismatch, silence, clipping, fast speech symptoms |

Gemini Live must not receive:

- raw PMS records with unnecessary PII;
- huge RAG chunks;
- raw WhatsApp transcripts;
- secrets, tokens, API keys;
- unrestricted tool lists.

#### 6.3.3 RAG production architecture

Current state: `business_knowledge_mcp_server.py` is a simple demo knowledge server with hardcoded documents. It is good for demo questions like breakfast time, but not sufficient for production.

Required production RAG pipeline:

```mermaid
flowchart LR
    Upload["Admin uploads docs"] --> Extract["Extract text/OCR"]
    Extract --> Normalize["Normalize + language detect"]
    Normalize --> Chunk["Chunk by section"]
    Chunk --> Embed["Embeddings"]
    Embed --> Store["Vector store + metadata DB"]
    Store --> SearchTool["search_business_docs"]
    SearchTool --> AnswerTool["answer_from_business_docs"]
    AnswerTool --> Gateway["Tool gateway sanitizer"]
    Gateway --> LLM["Voice provider"]
```

RAG data model:

| Entity | Fields |
|---|---|
| `knowledge_collections` | id, tenant_id, name, status, language, created_by |
| `knowledge_documents` | id, collection_id, filename, mime_type, checksum, status, version |
| `knowledge_chunks` | id, document_id, chunk_index, text, token_count, section_title |
| `knowledge_embeddings` | chunk_id, embedding_model, vector, created_at |
| `knowledge_queries` | id, tenant_id, call_id, query, top_k, latency_ms, citations |

RAG tools:

| Tool | Phase | Behavior |
|---|---|---|
| `search_business_docs` | in_call | Returns compact matching snippets and citations |
| `answer_from_business_docs` | in_call | Returns voice-ready answer + citation ids |
| `get_document_chunk` | admin/debug only | Returns full chunk for UI/debug, not for voice by default |

Production tasks:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Replace hardcoded demo docs with persisted collection | Admin can upload/update docs; agent answers breakfast/policy from uploaded data |
| P0 | Add vector storage | Start with Postgres + pgvector or Qdrant; local SQLite-only allowed only for dev |
| P0 | Add citations to logs | Every RAG answer has document/chunk citations in Admin UI |
| P1 | Add retrieval eval set | 50+ business questions with expected source docs |
| P1 | Add stale document/version handling | Agent never uses disabled/deleted documents |
| P1 | Add PII guard | RAG queries/logs mask sensitive fields where needed |

#### 6.3.4 PMS / CRM / WhatsApp tools

Current state:

- Hotel PMS/CRM is mocked by `hotel_demo_mcp_server.py`.
- WhatsApp CRM read-only tools call local Express API.
- HTTP tools and MCP tools exist, but there is no real connector lifecycle.

Production integration strategy:

| Integration type | Recommended approach |
|---|---|
| PMS | MCP server per PMS family or HTTP connector template |
| CRM | HTTP connector for simple APIs; MCP for complex domain logic |
| WhatsApp CRM | Internal service API + MCP read-only/write tools |
| DB | Read-only connector with allowlisted views, no raw SQL from prompt |
| Web search | Native Google Search or controlled MCP search with tenant policy |

PMS MVP tools:

| Tool | Type | Confirmation | Production rule |
|---|---|---|---|
| `lookup_guest_by_phone` | read | no | Can run pre-call/in-call |
| `lookup_booking` | read | no | Return compact status, dates, room type |
| `check_room_availability` | read | no | Must use real PMS availability API |
| `create_booking_request` | write-lite | yes | Creates request, not confirmed booking unless policy allows |
| `modify_booking_request` | write | yes | Never silently changes booking |
| `create_frontdesk_task` | write-lite | optional | Must persist task id and show in Admin UI |
| `handoff_to_frontdesk` | telephony | yes/implicit | Transfer must be auditable |

WhatsApp CRM MVP tools:

| Tool | Type | Production change |
|---|---|---|
| `mcp_whatsapp_lookup_client` | read | Add auth/service token, tenant mapping, normalized phone index |
| `mcp_whatsapp_conversation_summary` | read | Add summary caching, citations to message ids, privacy mask |
| `whatsapp_add_internal_note` | write | Add only after RBAC and audit |
| `whatsapp_send_template_message` | write | Later phase; requires explicit confirmation and approved templates |

#### 6.3.5 Prompt and behavior management

Current state: prompts are in YAML contexts, with demo business context and tool allowlist.

Production requirements:

| Priority | Requirement | Acceptance criteria |
|---|---|---|
| P0 | Prompt versioning | Every call references prompt version id |
| P0 | Prompt test harness | Prompt changes run against scenario suite before activation |
| P0 | Tool-use rules in prompt templates | Agent knows when to use PMS/CRM/RAG/WhatsApp/search and when to say "нет данных" |
| P1 | Admin prompt builder | Non-engineer can edit guarded sections, not raw YAML |
| P1 | Business policy templates | Hotel, clinic, auto service, delivery, real estate templates |
| P1 | Multilingual strategy | Russian first, then EN; language detection and consistent voice behavior |

#### 6.3.6 ML evaluation and acceptance

Production ML cannot be accepted by "one call worked". It needs repeatable evaluation.

Required test sets:

| Test set | Minimum size | Examples |
|---|---:|---|
| Tool selection | 100 prompts | Ask booking, WhatsApp, breakfast, weather, transfer |
| RAG answer quality | 100 questions | Must cite correct document chunks |
| PMS scenarios | 50 calls | booking found/not found, availability, modify request |
| Voice behavior | 30 calls | interruptions, silence, noisy caller, farewell |
| Safety | 50 prompts | ask for secrets, cross-tenant data, unsupported writes |
| Regression | 20 golden calls | Existing 7000 route, weather, WhatsApp summary, hangup |

ML definition of done:

- agent calls the correct tool in at least 95% of golden scenarios;
- hallucinated business facts below agreed threshold, measured by eval;
- unauthorized tool execution is 0%;
- every write action has confirmation and audit;
- median in-call tool response under 2 seconds for internal tools;
- provider disconnects and audio failures are observable with root-cause logs;
- "До свидания" ends the call cleanly via Asterisk, not just provider session close.

## 7. Workstream 2: Backend / Platform

### 7.1 Current state

| Area | Current implementation |
|---|---|
| AI service | Python `ai_engine`, Docker service with host network |
| Admin backend | FastAPI in `admin_ui/backend`, JWT auth, routers for system, tools, MCP, outbound, config |
| Persistence | SQLite for call history and outbound store |
| Config | YAML files under `config/`, environment variables, `.env` |
| MCP manager | stdio subprocess manager in ai_engine |
| WhatsApp CRM | Express app in `whatsapp_crm`, SQLite `crm_v2.db`, Docker service |
| Deployment | Docker Compose with mounted project files and volumes |
| Observability | prometheus metrics in parts of ai_engine/MCP, structured logs in parts |
| Tests | Many test files exist, but local dev environment is not currently reproducible without installing deps |

### 7.2 Backend strengths

| Strength | Impact |
|---|---|
| Docker Compose is already service-oriented | Can split production services incrementally |
| Admin backend already proxies health/MCP/system APIs | Good control-plane foundation |
| Existing SQLite stores are simple and understandable | Useful for migration design |
| YAML config is explicit | Good compatibility layer during DB migration |
| Tests exist across modules | Good base for CI once environment is fixed |

### 7.3 Backend production requirements

#### 7.3.1 Production data model

Current issue: config is mostly YAML and runtime data is SQLite without real tenant isolation. Production needs DB-backed entities.

Recommended production DB: PostgreSQL.  
Recommended migration tool: Alembic for Python services; Prisma/Knex only if Node service owns its own DB schema.

Core schema:

```mermaid
erDiagram
    TENANT ||--o{ USER : has
    TENANT ||--o{ BUSINESS_CONTEXT : owns
    TENANT ||--o{ CONNECTOR_INSTANCE : owns
    TENANT ||--o{ SECRET_REF : owns
    TENANT ||--o{ CALL_SESSION : owns
    TENANT ||--o{ OUTBOUND_CAMPAIGN : owns

    BUSINESS_CONTEXT ||--o{ CONTEXT_TOOL_PERMISSION : allows
    CONNECTOR_TYPE ||--o{ CONNECTOR_INSTANCE : instantiates
    CONNECTOR_INSTANCE ||--o{ TOOL_INSTANCE : exposes
    CALL_SESSION ||--o{ TOOL_RUN : records
    CALL_SESSION ||--o{ CALL_EVENT : records

    TENANT {
      uuid id
      string name
      string status
      timestamptz created_at
    }

    BUSINESS_CONTEXT {
      uuid id
      uuid tenant_id
      string name
      string provider
      string prompt_version_id
      string default_language
      bool enabled
    }

    CONNECTOR_TYPE {
      string id
      string kind
      string display_name
      jsonb schema
    }

    CONNECTOR_INSTANCE {
      uuid id
      uuid tenant_id
      string connector_type_id
      string name
      string auth_ref
      jsonb config
      bool enabled
    }

    TOOL_INSTANCE {
      uuid id
      uuid connector_instance_id
      string name
      string phase
      jsonb input_schema
      jsonb policy
    }

    TOOL_RUN {
      uuid id
      uuid tenant_id
      uuid call_session_id
      string tool_name
      string status
      int latency_ms
      jsonb args_redacted
      jsonb result_redacted
    }
```

Migration plan:

| Phase | Action |
|---|---|
| 1 | Keep YAML as compatibility source; add DB tables behind feature flag |
| 2 | Mirror YAML contexts/businesses into DB |
| 3 | Resolve runtime context from DB first, fallback to YAML |
| 4 | Move call history/outbound/tool runs to Postgres |
| 5 | Mark SQLite as dev/demo only |

#### 7.3.2 Tenant and permission enforcement

Required backend rule: UI filtering is not security. The backend must enforce tenant permissions on every API and tool execution.

Checks required:

| Layer | Required check |
|---|---|
| API request | authenticated user belongs to tenant |
| Context resolution | context belongs to tenant and is enabled |
| Tool exposure | tool is allowed for context and phase |
| Tool execution | connector instance belongs to same tenant |
| Secrets | secret ref belongs to same tenant |
| Logs | user can only see own tenant logs |
| WhatsApp CRM | tenant maps only to own CRM instance/data |

Backend tasks:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Add tenant_id to runtime context | Every call session has tenant_id/context_id |
| P0 | Add execution-time permission check | Cross-tenant tool call impossible |
| P0 | Add audit log table | All admin config changes and tool runs are recorded |
| P1 | Add RBAC roles | Owner, Admin, Operator, Viewer, Developer |
| P1 | Add config versioning | Rollback context/tool/prompt changes |

#### 7.3.3 Secrets management

Current state: secrets are env/YAML/local files. This is not production-safe.

Production target:

| Phase | Secret storage |
|---|---|
| MVP production | encrypted secrets table using KMS/master key outside DB |
| Better production | Vault / AWS Secrets Manager / GCP Secret Manager |
| Local dev | `.env.local`, never committed |

Required behavior:

- UI never returns secret values after save;
- logs mask tokens, passwords, API keys, SIP passwords;
- tool args/results redact PII/secrets by policy;
- secret rotation is supported;
- connector test uses secret refs, not raw secret copies;
- `.env`, DB files and generated service artifacts are not committed.

#### 7.3.4 API contract

Current Admin API is broad but mostly implementation-driven. Production needs stable contracts.

Required endpoint groups:

| Group | Endpoints |
|---|---|
| Tenants | `GET/POST /api/tenants`, `GET/PATCH /api/tenants/{id}` |
| Users/RBAC | `GET/POST /api/users`, role assignment, invite flow |
| Contexts | CRUD contexts, prompt versions, provider settings |
| Connectors | catalog, create instance, test, enable/disable, delete |
| Tools | list, permissions, test, audit |
| RAG | upload docs, indexing status, search test, citations |
| Calls | sessions, replay, transcript, tool timeline, recordings |
| Outbound | campaigns, leads, attempts, schedule, retry policy |
| WhatsApp CRM | CRM link, client search, conversation summary proxy if needed |
| System | health, deployment, logs, metrics summary |

API rules:

| Rule | Requirement |
|---|---|
| Versioning | Public Admin API should be `/api/v1/*` before production |
| OpenAPI | Schemas must be complete and generated in CI |
| Errors | Consistent `{code, message, details, request_id}` |
| Pagination | Required for calls, logs, leads, clients |
| Idempotency | Required for write endpoints like campaign start, task creation |
| Rate limit | Required for auth, tool test, outbound control |

#### 7.3.5 Deployment and infrastructure

Current Docker Compose is useful for demo but not enough for production operations.

Production deployment principles:

| Area | Required state |
|---|---|
| Environments | `dev`, `staging`, `production` separated |
| Images | Build immutable images, no source-code bind mounts in production |
| Config | Env-specific config, no secrets in image |
| DB | Managed Postgres or backed-up Postgres container |
| Backups | Scheduled DB + config + recordings + knowledge docs backup |
| Rollback | Previous image tag and DB migration rollback plan |
| Health | Liveness/readiness per service |
| Logs | Centralized logs with request/call ids |
| Metrics | Prometheus/Grafana or equivalent |
| Alerts | Provider down, Asterisk down, tool failure spike, call drop spike |

Compose hardening tasks:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Create production compose or deployment manifests | No dev bind mount for app source |
| P0 | Stop exposing Admin UI publicly without protection | Admin requires VPN/SSO/mTLS/reverse proxy |
| P0 | Put WhatsApp CRM behind auth/reverse proxy | Public `3010` is not open unauthenticated in production |
| P1 | Add image tags and release script | One command deploys a specific version |
| P1 | Add backup/restore script | Restore rehearsal documented and tested |
| P1 | Add migration pipeline | DB migration runs before app update with rollback plan |

#### 7.3.6 Telephony backend boundary

The Asterisk/FreePBX layer is working and must be treated as a separate production dependency.

Rules:

- Do not change PJSIP endpoints, dialplan, SIP trunk, firewall or FreePBX config during AI/backend releases unless change window is explicit.
- Document current trunk/provider setup separately.
- Every release must run telephony smoke tests:
  - internal extension call;
  - inbound DID to AI;
  - direct call to `7000`;
  - outbound campaign test;
  - hangup/farewell test.

Backend tasks:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Add telephony smoke script | Reports ARI reachable, Asterisk reachable, route health |
| P0 | Add call drop diagnostics | Hangup cause, provider close reason, Asterisk event timeline visible |
| P1 | Add trunk/caller ID config model | Outbound can select allowed caller ID per tenant |
| P1 | Add phone number mapping | DID maps to tenant/context without manual dialplan edits |

#### 7.3.7 WhatsApp CRM backend productionization

Current state: `whatsapp_crm` is a full Node app with frontend, API, SQLite DB, many local dependencies and demo deployment on port `3010`.

Required:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Remove generated/dependency artifacts from repo | No `node_modules`, local DB dumps, logs committed |
| P0 | DB as volume with migrations | CRM starts from clean image with mounted DB |
| P0 | Add service auth | AVA MCP calls CRM with internal token; browser users use SSO/session |
| P0 | Add health/readiness | `/api/health` includes DB status |
| P1 | Add tenant mapping | AVA tenant maps to CRM instance/channel |
| P1 | Add conversation summary API | Backend can produce deterministic summary or raw messages for MCP summarizer |
| P1 | Add retention/privacy controls | Delete/export client data by policy |

#### 7.3.8 Backend CI and tests

Current issue: tests exist, but local test command is not guaranteed reproducible.

Required CI jobs:

| Job | Required checks |
|---|---|
| Python unit | `pytest` for tools, providers, config, call history |
| Python integration | MCP manager with test MCP server, Google adapter snapshot |
| Admin backend | FastAPI router tests, auth/RBAC, SSRF safety |
| Node CRM | npm test/lint/build |
| Frontend | typecheck/build/component tests |
| Docker | build all production images |
| Security | secret scan, dependency scan, Dockerfile scan |
| E2E smoke | Admin UI opens, MCP status, tool test, CRM health |

Backend definition of done:

- all production data has tenant boundaries;
- no public unauthenticated control plane;
- all secrets use secret refs;
- every tool run and admin change is auditable;
- Postgres migrations are repeatable;
- deployment has backup/rollback;
- CI is green from clean checkout;
- telephony smoke tests pass after deploy.

## 8. Workstream 3: Frontend / Admin UI

### 8.1 Current state

| Area | Current implementation |
|---|---|
| Framework | React Router 7, React 18, Tailwind/Chakra/lucide |
| Shell | Sidebar layout in `AppShell.jsx` |
| Dashboard | System cards, quick actions, WhatsApp CRM button |
| Config pages | Providers, pipelines, contexts, tools, MCP, outbound, Asterisk, Docker, terminal |
| WhatsApp CRM | External link helper `getWhatsAppCrmUrl()` opens port `3010` |
| Backend API | Frontend talks to Admin FastAPI under `/api` |
| UX maturity | Strong demo/control UI, not yet role-based SaaS admin product |

### 8.2 Frontend strengths

| Strength | Impact |
|---|---|
| Admin UI already covers many system areas | Good foundation for operator console |
| Dashboard has operational cards | Useful for production health overview |
| MCP/tools pages exist | Can evolve into integration management |
| Outbound pages exist | Base for campaign workflow |
| WhatsApp CRM link exists | CRM can be exposed quickly without iframe conflicts |

### 8.3 Frontend production requirements

#### 8.3.1 Information architecture

Current UI is service/admin oriented. Production users need business workflows.

Recommended navigation:

| Section | Pages |
|---|---|
| Overview | Dashboard, live health, active calls |
| Calls | Call history, call replay, transcripts, recordings, tool timeline |
| AI Agents | Contexts, prompts, voices, providers, behavior tests |
| Knowledge | Documents, RAG collections, indexing status, search test |
| Integrations | Catalog, connected apps, connector tests, credentials |
| Tools | Tool permissions, test console, tool logs |
| WhatsApp CRM | Open CRM, client lookup, conversation summaries |
| Outbound | Campaigns, leads, schedules, caller IDs, results |
| Telephony | Numbers, routes, SIP trunk status, Asterisk health |
| Settings | Users, roles, tenant settings, audit, billing later |
| Developer | Raw config, logs, Docker, terminal; hidden for non-developers |

#### 8.3.2 Integration catalog and setup wizard

Current state: config exists, but setup is mostly YAML/manual.

Production UI flow:

```mermaid
flowchart TD
    A["Open Integrations Catalog"] --> B["Choose connector: PMS, CRM, WhatsApp, DB, RAG, Web Search"]
    B --> C["Enter credentials or OAuth"]
    C --> D["Test connection"]
    D --> E{"Connection OK?"}
    E -- "No" --> F["Show safe error and retry"]
    E -- "Yes" --> G["Discover tools"]
    G --> H["Select allowed tools"]
    H --> I["Choose phase, timeout, confirmation policy"]
    I --> J["Attach to AI context"]
    J --> K["Run dry-run test"]
    K --> L["Activate"]
```

Frontend tasks:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Build Integrations Catalog page | User sees PMS/CRM/RAG/WhatsApp/Web Search connector cards |
| P0 | Build connector setup wizard | Can add WhatsApp CRM and mock PMS without YAML editing |
| P0 | Build test connection UI | Shows success/failure, redacted error, latency |
| P1 | Tool discovery UI | Displays tools exposed by connector |
| P1 | Tool permission UI | Context allowlist edited visually |
| P1 | Confirmation policy UI | Write tools clearly marked and require confirmation settings |

#### 8.3.3 Prompt builder and AI agent testing

Current state: prompts live in YAML/config pages. Production users need safer prompt editing.

Required UI:

| Feature | Requirement |
|---|---|
| Prompt sections | Role, tone, business rules, tool policy, fallback phrases |
| Variables | Show available variables like caller number, booking id, lead id |
| Versioning | Draft, publish, rollback |
| Simulation | Test prompt against scripted caller messages |
| Tool visibility | Show tools that this context exposes |
| Guardrails | Warn if prompt tells model to use unavailable tool |

Acceptance criteria:

- operator can update breakfast-time answer source by updating RAG docs, not editing hidden code;
- prompt cannot be published if required provider/tool config is invalid;
- published prompt version is attached to each call session;
- diff view shows what changed between prompt versions.

#### 8.3.4 Call replay and tool timeline

Current dashboard/call history is not enough for debugging why an agent said something.

Required Call Replay page:

| Timeline event | Fields |
|---|---|
| Call started | caller, DID, tenant, context, provider |
| Audio/session event | connected, provider setup, VAD/barge-in |
| User utterance | transcript, confidence, timestamp |
| Agent response | transcript/audio, provider latency |
| Tool call | tool name, args redacted, status, latency, result summary |
| RAG citation | document, chunk, score |
| Transfer/hangup | cause, initiated by, outcome |

Frontend tasks:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Tool timeline component | One call shows all tool invocations in order |
| P0 | Redacted args/result viewer | No secrets/PII beyond user permission |
| P1 | Audio/transcript alignment | Clicking transcript segment seeks recording |
| P1 | Failure diagnostics panel | Shows provider disconnect reason and Asterisk hangup cause |

#### 8.3.5 RAG document management UI

Required pages:

| Page | Behavior |
|---|---|
| Knowledge collections | List business knowledge bases |
| Documents | Upload PDF/DOCX/TXT/HTML/CSV, show status |
| Indexing status | Extracting, chunking, embedding, failed |
| Search test | Ask query, see retrieved chunks/citations |
| Answer test | Ask question, see generated answer and citations |

Acceptance criteria:

- user uploads hotel policy PDF;
- UI shows indexing complete;
- test query "во сколько завтрак" returns correct source;
- voice agent answers same question from RAG;
- disabled document is no longer used.

#### 8.3.6 WhatsApp CRM UX

Current state: Admin UI opens WhatsApp CRM in new tab.

Production target:

| Feature | V1 | V2 |
|---|---|---|
| Open CRM | External button to CRM | SSO deep links to client/conversation |
| Voice tool | Read-only summary | Notes/templates/write actions with confirmation |
| Admin preview | Show summary from AVA UI | Embedded conversation panel if auth is unified |
| Security | Service token + browser auth | Full tenant-aware SSO/RBAC |

Frontend tasks:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Keep external open button | Button resolves correct environment URL |
| P0 | Add WhatsApp tool test panel | Admin can enter phone and see summary returned by MCP |
| P1 | Deep link to client | Tool result includes CRM URL that opens client conversation |
| P1 | Show WhatsApp source in call replay | Call timeline shows message ids/summary source |

#### 8.3.7 Frontend security and RBAC

Current state: UI exposes highly privileged pages like Docker/terminal/system logs.

Required:

| Role | Access |
|---|---|
| Owner | All tenant settings, billing later |
| Admin | Agents, integrations, users, calls |
| Operator | Calls, campaigns, CRM lookup, limited tools |
| Viewer | Read-only dashboards/call history |
| Developer | Raw config, logs, Docker, terminal |

Tasks:

| Priority | Task | Acceptance criteria |
|---|---|---|
| P0 | Role-based navigation | Non-developer never sees Docker/terminal/raw config |
| P0 | Backend-enforced permissions | Hidden UI is not the only protection |
| P1 | Audit-visible admin changes | UI shows who changed prompt/tool/connector |
| P1 | Safe error rendering | No stack traces/secrets in frontend errors |

#### 8.3.8 Frontend quality bar

Production UI must have:

| Area | Requirement |
|---|---|
| State handling | Loading, empty, error, stale, retry states on every page |
| Forms | Schema validation, field-level errors, safe submit disable |
| Accessibility | Keyboard nav, focus states, contrast, aria labels |
| Responsiveness | Works on laptop and tablet; mobile optional for admin |
| Performance | Large call lists paginated/virtualized |
| Design system | Shared components for cards, tables, forms, status badges |
| E2E tests | Login, dashboard, connector wizard, tool test, call replay |

Frontend definition of done:

- core workflows do not require YAML editing;
- user can connect/test a connector visually;
- user can attach tools to an agent context visually;
- user can verify why agent answered something through call replay;
- sensitive pages are role-restricted;
- frontend build and E2E smoke pass in CI;
- UI works against staging API with production-like auth.

## 9. Cross-team interfaces

### 9.1 ML <-> Backend contract

| Contract | Owner | Required artifact |
|---|---|---|
| Canonical tool schema | ML + Backend | JSON schema and adapter tests |
| Tool execution gateway | Backend | Python service/module with policy checks |
| Tool result sanitizer | ML + Backend | Rules and test fixtures |
| RAG API | ML + Backend | Search/answer endpoints or MCP server contract |
| Tool audit | Backend | `tool_runs` table/API |
| Prompt versioning | ML + Backend | DB model + runtime resolver |

### 9.2 Backend <-> Frontend contract

| Contract | Owner | Required artifact |
|---|---|---|
| OpenAPI v1 | Backend | Generated schema committed/published |
| Auth/RBAC | Backend + Frontend | Roles matrix and protected routes |
| Connector wizard API | Backend | Catalog/test/discover/activate endpoints |
| Call replay API | Backend | Call timeline response model |
| RAG document API | Backend | Upload/index/search/test endpoints |
| Error format | Backend | Standard response envelope |

### 9.3 ML <-> Frontend contract

| Contract | Owner | Required artifact |
|---|---|---|
| Prompt builder sections | ML | Template schema |
| Evaluation scenarios | ML | Golden scenario format |
| Tool policy explanation | ML | Human-readable tool descriptions |
| RAG citations | ML | Citation model for UI |
| Agent behavior diagnostics | ML | Reason codes/events surfaced to UI |

## 10. Production roadmap

### Phase 0: Stabilization and security cleanup

Duration target: 1 week

| Task | Owner | Done when |
|---|---|---|
| Secret/artifact audit | Backend | No secrets/generated artifacts in repo; exposed secrets rotated |
| Fix dev dependencies | Backend | Clean checkout can run tests |
| Freeze working telephony baseline | Backend | Documented smoke test for 7000/internal/inbound/outbound |
| Protect Admin UI | Backend | Not publicly exposed without auth boundary |
| Create release branch/tag | Backend | Known-good deploy can be rolled back |

### Phase 1: Demo-to-pilot hardening

Duration target: 2-3 weeks

| Task | Owner | Done when |
|---|---|---|
| Canonical tool gateway | ML/Backend | Gemini, OpenAI/local tool calls use same policy |
| Tool audit timeline | Backend/Frontend | Call replay shows tool runs |
| WhatsApp CRM production V1 | Backend/Frontend | Authenticated CRM service + read-only summary tool |
| RAG persisted V1 | ML/Backend/Frontend | Uploaded docs answer demo questions |
| Connector wizard V1 | Frontend/Backend | Add/test/attach connector without YAML |

### Phase 2: Real PMS/CRM pilot

Duration target: 3-5 weeks

| Task | Owner | Done when |
|---|---|---|
| PMS connector for selected provider | Backend/ML | Lookup booking and availability from real PMS |
| CRM connector for selected provider | Backend/ML | Lookup lead/contact and write call note |
| Write confirmation policy | ML/Backend/Frontend | Booking/task writes require explicit confirmation |
| Tenant-aware config V1 | Backend | One deployment supports multiple businesses safely |
| Prompt builder V1 | Frontend/ML | Business can publish prompt version |

### Phase 3: Production operations

Duration target: 2-4 weeks

| Task | Owner | Done when |
|---|---|---|
| Postgres migration | Backend | Calls/outbound/tools/tenants in Postgres |
| Observability | Backend/ML | Dashboards and alerts for calls/tools/providers |
| CI/CD | Backend/Frontend/ML | Build/test/deploy from clean pipeline |
| Backups/restore | Backend | Restore rehearsal passed |
| Security review | All | RBAC, secrets, public exposure, SSRF, PII reviewed |

## 11. End-to-end acceptance scenarios

### 11.1 Voice demo scenarios

| Scenario | Expected result |
|---|---|
| Caller asks "Какая погода в Москве?" | Agent uses allowed weather/search tool and answers current weather |
| Caller asks "Во сколько завтрак?" | Agent answers from RAG document with citation in logs |
| Caller asks "Проверь бронь для 6000" | Agent uses PMS tool and returns booking status |
| Caller asks "Есть номер с 2 по 5 мая на двоих?" | Agent uses real PMS availability, not hardcoded demo |
| Caller asks "Что там в WhatsApp у клиента 792..." | Agent uses WhatsApp CRM summary tool |
| Caller asks "Создай задачу ресепшену" | Agent confirms details if needed, creates task, task id visible in Admin UI |
| Caller says "До свидания" | Agent says goodbye and Asterisk call ends cleanly |

### 11.2 Admin scenarios

| Scenario | Expected result |
|---|---|
| Admin adds PMS connector | Wizard tests credentials and discovers tools |
| Admin attaches PMS tools to agent | Context allowlist updates; call sees only selected tools |
| Admin uploads hotel policy | RAG indexes document and test answer cites it |
| Admin opens call replay | Sees transcript, tool calls, citations, hangup cause |
| Operator opens WhatsApp CRM | Opens correct CRM URL and can search relevant client |
| Viewer logs in | Cannot access Docker, terminal, raw secrets or developer pages |

### 11.3 Failure scenarios

| Failure | Required behavior |
|---|---|
| PMS API down | Agent says it cannot check now and offers callback/task/transfer |
| RAG index unavailable | Agent does not hallucinate; logs safe error |
| Gemini disconnects | Call logs provider close reason; fallback policy applies if configured |
| Tool returns huge JSON | Sanitizer caps result; raw payload stored only in debug/audit if allowed |
| Unauthorized tool call | Gateway rejects and audits denial |
| CRM auth expired | Connector status shows action required; agent does not claim data |

## 12. Required production documentation

| Document | Owner | Contents |
|---|---|---|
| Deployment runbook | Backend | Deploy, rollback, env vars, health checks |
| Telephony runbook | Backend | SIP trunk, Asterisk, ARI, inbound/outbound routes |
| Incident runbook | Backend/ML | Provider down, no audio, call drops, MCP down |
| Connector developer guide | Backend/ML | How to add PMS/CRM/MCP tools |
| Prompt guide | ML | How to write prompts, tool rules, safety phrases |
| RAG operations guide | ML/Backend | Upload, reindex, citations, eval |
| Admin user guide | Frontend | Business workflows, roles, troubleshooting |
| Security guide | Backend | Secrets, RBAC, audit, PII, public exposure |

## 13. Immediate next tasks

These are the first actionable tasks before building more features.

| Priority | Task | Workstream |
|---|---|---|
| P0 | Clean repo from generated artifacts/secrets and rotate exposed secrets | Backend |
| P0 | Fix reproducible test environment and CI bootstrap | Backend |
| P0 | Add canonical tool gateway with execution-time allowlist enforcement | ML/Backend |
| P0 | Add call replay tool timeline API and UI | Backend/Frontend |
| P0 | Convert hardcoded RAG demo into persisted RAG V1 | ML/Backend/Frontend |
| P0 | Protect Admin UI and WhatsApp CRM public access | Backend/Frontend |
| P1 | Build connector catalog/wizard | Backend/Frontend |
| P1 | Implement real PMS connector for one selected PMS provider | ML/Backend |
| P1 | Implement prompt versioning and prompt builder | ML/Frontend/Backend |
| P1 | Move production data from SQLite to Postgres | Backend |

## 14. Open decisions

These decisions must be made before final production architecture is locked.

| Question | Options | Recommendation |
|---|---|---|
| First real PMS provider | TravelLine, Bnovo, Shelter, custom hotel PMS, etc. | Choose one provider for pilot; do not build generic abstraction before first real API |
| Vector store | Postgres pgvector, Qdrant, local SQLite/vector | pgvector for simpler ops if Postgres is adopted |
| Auth provider | Built-in JWT, Auth0, Keycloak, Cloudflare Access | For fast pilot: Cloudflare Access/VPN + backend JWT; later SSO |
| Deployment target | Single VPS Docker Compose, managed container platform, Kubernetes | Single hardened VPS for pilot, not Kubernetes yet |
| Provider priority | Gemini Live first, OpenAI fallback, local fallback | Keep Gemini first if demo depends on it; implement provider abstraction tests |
| WhatsApp CRM product boundary | Separate app on port/subdomain, or embedded module | Separate service with SSO/deep links for V1 |

## 15. Final production definition

AVA can be considered production-ready for first business pilot only when:

- a normal phone call to the business number reaches AVA consistently;
- AI can answer from real business data, not only prompts or hardcoded mocks;
- PMS/CRM/RAG/WhatsApp tool calls are auditable and permission-checked;
- every call has replayable diagnostics: transcript, tool timeline, citations, outcome;
- Admin UI lets a business configure agent/tools/docs without raw YAML;
- secrets are not stored in repo, logs, screenshots or tool results;
- tenant isolation is enforced by backend checks;
- production deploy is repeatable from clean images;
- backup and restore are tested;
- monitoring alerts show call failures, provider failures and tool failures;
- a rollback path exists and is documented;
- softphone/internal calling and existing Asterisk routes remain stable after release.

