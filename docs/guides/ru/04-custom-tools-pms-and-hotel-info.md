# Гайд 4: Свои инструменты для нейросети — PMS по API и справка об отеле из файла

Это пошаговое руководство для начинающего разработчика: как добавить **два инструмента (tools)**, которые модель (Gemini Live, OpenAI Realtime или pipeline) сможет вызывать во время звонка:

1. **`pms_list_bookings`** — HTTP-запрос в вашу PMS по API (`/bookings` с датами и ключом), ответ для голоса: какие номера заняты/свободны.
2. **`hotel_get_general_info`** — ответ из **локального файла** (JSON или Markdown) с общей информацией об отеле (адрес, завтрак, парковка и т.д.).

> **Прочитай сначала:** tools для **телефонного звонка** настраиваются в `config/ai-agent.yaml` и попадают в модель через `contexts.<имя>.tools`. Admin UI на звонок это **не переключает**. См. также [Гайд 1: Gemini Live + tools](01-google-live-to-openai-realtime.md) и [индекс гайдов](README.md).

---

## Как tools попадают в нейросеть (коротко)

```mermaid
flowchart LR
  YAML[ai-agent.yaml] -->|contexts.demo_google_live.tools| Allow[Список имён tools]
  Allow --> Engine[ai_engine]
  Engine --> Adapter[GoogleToolAdapter / OpenAI / Pipeline]
  Adapter --> Model[Gemini / OpenAI / LLM]
  Model -->|function call| Engine
  Engine --> Exec[HTTP или MCP или Python]
  Exec --> Model
```

| Слой | Где лежит |
|------|-----------|
| **Разрешить tool на звонке** | `contexts.<контекст>.tools: [...]` |
| **HTTP без своего Python** | `in_call_tools:` + имя в `tools` |
| **Своя логика + файл / сложный разбор** | `mcp.servers` + `src/mcp_servers/*.py` |
| **Встроенные** (hangup, transfer) | `src/tools/telephony/`, `registry.py` |

---

## Часть A. Tool для PMS: запрос `/bookings` по датам

### Вариант A1 (рекомендуется начать): только YAML — `in_call_http_lookup`

Не нужно писать Python. AVA уже умеет вызывать HTTP из звонка ([`src/tools/http/in_call_lookup.py`](../../../src/tools/http/in_call_lookup.py), документация: [`TOOL_CALLING_GUIDE.md`](../../TOOL_CALLING_GUIDE.md)).

#### Шаг 1. Секреты в `.env`

```bash
# Базовый URL вашей PMS (без слэша в конце)
PMS_API_BASE_URL=https://pms.example.com/api/v1
# Ключ API (Bearer, X-Api-Key — как у вас в PMS)
PMS_API_KEY=your_secret_key_here
```

В YAML подставляется как `${PMS_API_KEY}` (см. [`ENVIRONMENT_VARIABLES.md`](../../ENVIRONMENT_VARIABLES.md)).

#### Шаг 2. Описать tool в `config/ai-agent.yaml`

В секцию **`in_call_tools:`** (в репозитории ~строка 1745) добавьте:

```yaml
in_call_tools:
  pms_list_bookings:
    kind: in_call_http_lookup
    enabled: true
    description: >-
      Query the hotel PMS for bookings and room occupancy between two dates.
      Use when the caller asks which rooms are free, occupied, or what is booked
      for specific dates. Dates must be YYYY-MM-DD.
    timeout_ms: 8000
    url: "${PMS_API_BASE_URL}/bookings"
    method: GET
    headers:
      Authorization: "Bearer ${PMS_API_KEY}"
      Accept: "application/json"
    query_params:
      date_from: "{date_from}"
      date_to: "{date_to}"
    parameters:
      - name: date_from
        type: string
        description: "Start date YYYY-MM-DD (inclusive)"
        required: true
      - name: date_to
        type: string
        description: "End date YYYY-MM-DD (inclusive)"
        required: true
    # Если PMS отдаёт большой JSON — лучше true и сузить поля в prompt
    return_raw_json: true
    error_message: >-
      Сейчас не удалось получить данные из системы бронирования. Предложите перезвонить или связаться с администратором.
```

**Подстройте под ваш API:**

| Ваш PMS | Что поменять |
|---------|----------------|
| POST вместо GET | `method: POST`, убрать `query_params`, добавить `body_template` |
| Ключ в заголовке `X-Api-Key` | `headers: { X-Api-Key: "${PMS_API_KEY}" }` |
| Другие имена полей дат | `query_params` или тело: `check_in`, `check_out` и т.д. |
| Ответ вложенный | `return_raw_json: false` + `output_variables` (см. ниже) |

Пример с **выборочными полями** (если ответ `{ "data": { "rooms": [...] } }`):

```yaml
    return_raw_json: false
    output_variables:
      rooms_json: "data.rooms"
      summary: "data.voice_summary"
```

Тогда модель получит короткий JSON, а не весь ответ PMS.

#### Шаг 3. Разрешить tool в контексте звонка

В **`contexts.demo_google_live`** (или ваш рабочий контекст) в список **`tools:`** добавьте имя **точно как ключ** в `in_call_tools`:

```yaml
contexts:
  demo_google_live:
    provider: google_live
    tools:
      - pms_list_bookings    # <-- новый tool
      - hangup_call
      # ... остальные mcp_hotel_* при необходимости
```

Можно также явно перечислить in-call tools (опционально):

```yaml
    in_call_http_tools:
      - pms_list_bookings
```

#### Шаг 4. Научить модель, когда вызывать tool

В **`prompt`** того же контекста добавьте блок:

```yaml
    prompt: >
      ...
      PMS / ЗАНЯТОСТЬ НОМЕРОВ:
      - Если гость спрашивает свободные или занятые номера, загрузку на даты,
        «что занято с ... по ...» — вызови инструмент pms_list_bookings с date_from и date_to.
      - Не выдумывай список номеров. Сначала tool, потом короткий ответ голосом (1–3 предложения).
      - Если API вернул ошибку — скажи честно и предложи уточнить даты или перезвонить.
```

#### Шаг 5. Перезапуск и проверка

```bash
docker compose restart ai_engine
docker compose logs -f ai_engine | grep -iE "pms_list_bookings|in-call HTTP|tool"
```

На тестовом звонке спросите: «Какие номера свободны с 10 по 15 мая?» В логах должны быть регистрация tool и HTTP-запрос.

---

### Вариант A2: свой MCP-сервер для PMS (сложный API или красивый голосовой ответ)

Используйте, если:

- ответ PMS большой и его нужно **сжать** («заняты 101, 102; свободны 201, 202»);
- нужна **несколько операций** (`/bookings`, `/rooms`, `/rates`);
- уже есть демо-паттерн: [`src/mcp_servers/hotel_demo_mcp_server.py`](../../../src/mcp_servers/hotel_demo_mcp_server.py) (сейчас **mock**, не реальный HTTP).

**План:**

1. Скопировать `hotel_demo_mcp_server.py` → `pms_real_mcp_server.py`.
2. В функции `list_bookings_by_dates` делать `urllib`/`httpx` на `${PMS_API_BASE_URL}/bookings` с ключом из `os.environ`.
3. Парсить JSON и возвращать `_voice_result(spoken="...", occupied=[...], free=[...])` — поле **`spoken`** обязательно для голоса (см. `speech_field: spoken` в MCP config).
4. Зарегистрировать в YAML:

```yaml
mcp:
  enabled: true
  servers:
    pms_real:
      transport: stdio
      command:
        - python3
        - "-m"
        - src.mcp_servers.pms_real_mcp_server
      env:
        PMS_API_BASE_URL: ${PMS_API_BASE_URL}
        PMS_API_KEY: ${PMS_API_KEY}
      tools:
        - name: list_bookings_by_dates
          expose_as: mcp_pms_list_bookings
          speech_field: spoken
```

5. В `contexts.*.tools` добавить `mcp_pms_list_bookings`.

Подробнее про MCP: [`MCP_INTEGRATION.md`](../../MCP_INTEGRATION.md).

---

## Часть B. Tool «общая информация об отеле» из локального файла

Демо [`business_knowledge_mcp_server.py`](../../../src/mcp_servers/business_knowledge_mcp_server.py) хранит текст **внутри Python**. Для **вашего файла на диске** удобнее отдельный лёгкий MCP-сервер.

### Шаг 1. Подготовить файл с данными

На сервере (том Docker, например `/app/data/`):

**`/app/data/hotel_general_info.json`** — пример:

```json
{
  "hotel_name": "Отель Пример",
  "address": "ул. Примерная, 1, Москва",
  "check_in": "15:00",
  "check_out": "12:00",
  "breakfast": "07:00–11:00, ресторан на 1 этаже",
  "parking": "Подземная парковка, 500 руб/сутки",
  "wifi": "Бесплатный Wi‑Fi, пароль на ресепшене",
  "pets": "Мелкие животные по согласованию",
  "spa": "10:00–22:00, запись на ресепшене",
  "phone_reception": "+7 (495) 000-00-00"
}
```

Или **`hotel_general_info.md`** — свободный текст; сервер ниже умеет оба формата.

### Шаг 2. Создать MCP-сервер (шаблон)

Файл: **`src/mcp_servers/hotel_info_file_mcp_server.py`**

Логика (упрощённо — вставьте в проект или попросите разработчика):

- при старте читать путь из `HOTEL_INFO_FILE` (по умолчанию `/app/data/hotel_general_info.json`);
- tool **`get_hotel_general_info`** с опциональным параметром `topic` (`breakfast`, `parking`, `all`);
- возвращать `structured.spoken` — 1–3 предложения для озвучивания;
- при `topic=all` — краткая сводка по всем полям JSON или первые 500 символов MD.

Минимальный каркас handler в стиле других MCP в репозитории:

```python
# Псевдокод — тот же протокол stdio, что weather_mcp_server / hotel_demo
def get_hotel_general_info(topic: str = "all") -> dict:
    data = _load_file()  # json.load или path.read_text()
    spoken = _format_for_voice(data, topic)
    return {"content": [{"type": "text", "text": spoken}],
            "structured": {"spoken": spoken, "topic": topic}}
```

### Шаг 3. Подключить в `config/ai-agent.yaml`

```yaml
mcp:
  servers:
    hotel_info_file:
      transport: stdio
      command:
        - python3
        - "-m"
        - src.mcp_servers.hotel_info_file_mcp_server
      env:
        HOTEL_INFO_FILE: /app/data/hotel_general_info.json
      defaults:
        timeout_ms: 5000
        slow_response_message: Секунду, открою справку об отеле...
      tools:
        - name: get_hotel_general_info
          expose_as: mcp_hotel_general_info
          speech_field: spoken
          description: >-
            General hotel information from the property guide file:
            address, check-in/out, breakfast, parking, Wi-Fi, pets, spa.
            Use when the guest asks about hotel services, not room availability by date.
```

Смонтируйте файл в `docker-compose.yml` для `ai_engine`:

```yaml
volumes:
  - ./data/hotel_general_info.json:/app/data/hotel_general_info.json:ro
```

### Шаг 4. Allowlist и prompt

```yaml
contexts:
  demo_google_live:
    tools:
      - mcp_hotel_general_info
      - pms_list_bookings
      - hangup_call
    prompt: >
      ...
      СПРАВКА ОБ ОТЕЛЕ (файл):
      - Вопросы про адрес, завтрак, парковку, Wi‑Fi, животных, спа — инструмент mcp_hotel_general_info.
      - Не путай с занятостью номеров по датам — для дат используй pms_list_bookings.
```

### Шаг 5. Перезапуск

```bash
docker compose restart ai_engine
```

Проверка MCP:

```bash
docker compose logs ai_engine 2>&1 | grep -iE "hotel_info_file|mcp_hotel_general_info|Registered MCP"
```

---

## Сводная таблица двух tools

| Tool | Тип | Источник данных | Когда вызывать |
|------|-----|-----------------|----------------|
| `pms_list_bookings` | `in_call_http_lookup` | HTTP `${PMS_API_BASE_URL}/bookings` | Даты, занятость, брони |
| `mcp_hotel_general_info` | MCP stdio | Локальный JSON/MD | Адрес, завтрак, парковка, правила |

Имена в **`tools:`** контекста должны **совпадать** с ключом `in_call_tools` или `expose_as` в MCP.

---

## Чеклист перед продакшеном

- [ ] `PMS_API_KEY` только в `.env`, не в git
- [ ] Tool добавлен в `contexts.<ваш_контекст>.tools`
- [ ] В `prompt` явно разделены: «занятость по датам» vs «общая справка»
- [ ] `docker compose restart ai_engine` после правок YAML
- [ ] Тестовый звонок + логи: tool call → HTTP 200 / MCP ok → короткий голосовой ответ
- [ ] PMS API доступен **с IP сервера AVA** (не с ПК в РФ, если API режет гео)

---

## Типичные ошибки

| Симптом | Причина | Решение |
|---------|---------|---------|
| Модель «придумывает» номера | Tool не в `contexts.*.tools` | Добавить имя в allowlist |
| Tool не в списке у Gemini | Опечатка в имени | Имена только `[A-Za-z0-9_]` |
| HTTP 401/403 | Неверный ключ или заголовок | Проверить `Authorization` / `X-Api-Key` |
| HTTP timeout | PMS медленная | Увеличить `timeout_ms` |
| MCP «file not found» | Нет volume | Примонтировать `hotel_general_info.json` |
| Gemini 1007 на setup | Схема tool с лишними JSON Schema полями | MCP adapter чистит схему; для HTTP — упростить `parameters` |

---

## Откат

Удалите строки `pms_list_bookings` / `mcp_hotel_general_info` из `contexts.*.tools` и блоки из `in_call_tools` / `mcp.servers`, затем:

```bash
docker compose restart ai_engine
```

---

## Связанные материалы

- [Гайд 1: Gemini Live + tools](01-google-live-to-openai-realtime.md)
- [TOOL_CALLING_GUIDE.md](../../TOOL_CALLING_GUIDE.md) — in-call HTTP, pre-call, webhooks
- [MCP_INTEGRATION.md](../../MCP_INTEGRATION.md)
- Демо hotel (mock PMS): [`hotel_demo_mcp_server.py`](../../../src/mcp_servers/hotel_demo_mcp_server.py), `mcp.servers.hotel_demo` в `ai-agent.yaml`
- Демо knowledge (в коде): [`business_knowledge_mcp_server.py`](../../../src/mcp_servers/business_knowledge_mcp_server.py)

Если нужен готовый файл `hotel_info_file_mcp_server.py` в репозитории — это отдельная задача на разработку; в этом гайде описана полная схема подключения.
