# Гайд 1: Переход с Google Live на OpenAI Realtime (с поддержкой инструментов)

Это подробное руководство описывает процесс переключения вашего голосового ассистента в платформе **AVA (Asterisk AI Voice Agent)** с монолитного провайдера **Google Gemini Live** (`google_live`) на монолитный провайдер **OpenAI Realtime** (`openai_realtime`) с сохранением полной поддержки выполнения функций (tools) и интеграций (MCP-серверы, телефония).

---

## Прочитай сначала!

> **Важное разграничение сред:**
> - **Реальный телефонный звонок** обрабатывается контейнером `ai_engine`. В этом режиме подключение к ИИ идет **напрямую с вашего сервера** на веб-сокеты Google или OpenAI.
> - **Sandbox (Песочница в веб-панели)** использует встроенный WebSocket-прокси на бэкенде админки (`admin_ui/backend/main.py` на пути `/api/sandbox-ws`).
>
> Этот гайд описывает перевод **реальных телефонных звонков** на OpenAI Realtime. Настройки Sandbox регулируются в веб-интерфейсе отдельно.

---

## 1. Что такое монолитное подключение (Monolithic)?

В AVA поддерживается два класса обработки ИИ-сессий:
1. **Монолитные провайдеры (Monolithic / Full-agent)**: Одно сквозное веб-сокет соединение. Провайдер сам принимает аудиопоток, сам распознает речь (STT), сам думает (LLM) и сам синтезирует аудио-ответ в реальном времени (TTS). Это обеспечивает минимальную задержку (поддерживается Google Live и OpenAI Realtime).
2. **Модульные пайплайны (Modular Pipelines)**: Режим STT -> LLM -> TTS, где на каждом этапе вызывается отдельное API или локальная модель (описан в Гайде 2).

```mermaid
flowchart LR
  subgraph Google_Gemini_Live [Режим Gemini Live]
    A[Микрофон / Asterisk] -->|Аудио поток| B(Google Live WebSocket)
    B -->|Синтезированное аудио| C[Динамик / Asterisk]
  end

  subgraph OpenAI_Realtime [Режим OpenAI Realtime]
    D[Микрофон / Asterisk] -->|Аудио поток| E(OpenAI Realtime WebSocket)
    E -->|Синтезированное аудио| F[Динамик / Asterisk]
  end
```

---

## 2. Разница между версиями OpenAI Realtime: GA и Beta

В платформе AVA поддерживается две версии протокола OpenAI Realtime (настраивается параметром `api_version` в `config/ai-agent.yaml`):

| Параметр | Версия GA (Общедоступная) | Версия Beta (Устаревшая) |
| :--- | :--- | :--- |
| **`api_version`** | `ga` (рекомендуется) | `beta` |
| **Рекомендуемая модель** | `gpt-realtime` или `gpt-realtime-mini` | `gpt-4o-realtime-preview-2024-12-17` |
| **Заголовки запроса** | Стандартные | Передается заголовок `OpenAI-Beta: realtime=2024-10-01` |
| **Структура VAD** | Настройки VAD вложены в аудио-схему | Линейная структура настроек |
| **Формат вывода** | Нативный `pcm16` 24kHz | Нативный `pcm16` 24kHz |

> **Рекомендация:** Для большинства новых аккаунтов используйте `api_version: ga` и модель `gpt-realtime` (или `gpt-realtime-mini` для снижения затрат на звонки в 2-3 раза). Если ваш аккаунт имеет ограничения по доступу к GA-моделям, используйте `api_version: beta` и модель `gpt-4o-realtime-preview-2024-12-17`.

---

## 3. Настройка переменных окружения (`.env`)

Перед переключением необходимо прописать ваш API-ключ OpenAI.

1. Откройте файл `.env` в корне проекта.
2. Найдите секцию настроек OpenAI и укажите ваш рабочий ключ (требуется баланс на платформе OpenAI Platform):
   ```bash
   # OpenAI API Key (обязателен для openai_realtime и модульных пайплайнов)
   OPENAI_API_KEY=sk-proj-YOUR_ACTUAL_API_KEY_HERE
   ```
3. Проверьте работоспособность ключа напрямую с сервера:
   ```bash
   curl -X GET "https://api.openai.com/v1/models" \
     -H "Authorization: Bearer ${OPENAI_API_KEY}"
   ```
   Если вы получили JSON-список моделей, значит, ключ активен.

---

## 4. Конфигурация YAML (`config/ai-agent.yaml`)

Все изменения вносятся в файл конфигурации `config/ai-agent.yaml`.

### Шаг A: Включение провайдера `openai_realtime`
По умолчанию провайдер выключен. Найдите блок `providers.openai_realtime` (строка ~1614) и активируйте его:

```yaml
providers:
  openai_realtime:
    base_url: wss://api.openai.com/v1/realtime
    capabilities:
      - stt
      - llm
      - tts
    continuous_input: true
    egress_pacer_enabled: false   # Выключено, так как Asterisk сам регулирует темп
    enabled: true                 # <-- ИЗМЕНИТЬ С false НА true
    greeting: Hello, how can I help you today?
    input_encoding: ulaw
    input_sample_rate_hz: 8000
    instructions: You are a voice assistant. Always speak your responses out loud.
    api_version: ga               # <-- ИЗМЕНИТЬ на ga (или оставить beta для старых моделей)
    model: gpt-realtime           # <-- ИЗМЕНИТЬ на gpt-realtime (или gpt-realtime-mini)
    output_encoding: mulaw
    output_sample_rate_hz: 24000
    provider_input_encoding: linear16
    provider_input_sample_rate_hz: 24000
    response_modalities:
      - audio
      - text
    target_encoding: mulaw
    target_sample_rate_hz: 8000
    temperature: 0.6
    turn_detection:
      type: server_vad
      threshold: 0.5              # Чувствительность детектора голоса (VAD)
      silence_duration_ms: 1000   # Пауза в 1 сек после речи клиента перед ответом ИИ
      prefix_padding_ms: 300      # Буфер пред-записи
    type: openai_realtime
    voice: alloy                  # Голос (alloy, ash, ballad, coral, echo, shimmer и др.)
```

### Шаг B: Настройка контекста звонка (Context)
Контекст определяет логику конкретного сценария (приветствие, системный промпт, набор доступных функций). По умолчанию в системе настроен демонстрационный контекст `demo_openai`.

Давайте добавим в него поддержку MCP-серверов и бизнес-инструментов, скопировав их из `demo_google_live`.

Найдите блок `contexts.demo_openai` (строка ~751) и обновите его:

```yaml
contexts:
  demo_openai:
    greeting: >-
      Hi {caller_name}, I'm Multilingual Ava running on OpenAI Realtime.
      How can I assist you with the hotel or WhatsApp CRM demo today?
    profile: telephony_ulaw_8k
    provider: openai_realtime
    business: hotel_demo          # <-- Добавляем привязку к демо-бизнесу (hotel PMS)
    prompt: >
      You are Ava, a helpful voice assistant running on OpenAI Realtime API.
      
      You can access business knowledge, check hotel bookings, or look up WhatsApp CRM.
      Use the available tools whenever the caller asks for specific data.
      
      Keep your responses conversational, short (1-3 sentences) and speak them out loud.
      
      CALL ENDING PROTOCOL:
      - If the user says goodbye, call the hangup_call tool immediately.
    tools:
      # Скопированный список инструментов для полноценного демо:
      - mcp_weather_get_city
      - mcp_business_search_docs
      - mcp_business_answer_docs
      - mcp_hotel_lookup_guest
      - mcp_hotel_lookup_booking
      - mcp_hotel_check_availability
      - mcp_hotel_create_booking_request
      - mcp_whatsapp_conversation_summary
      - transfer
      - cancel_transfer
      - hangup_call                # Важнейший инструмент для корректного вешания трубки
      - send_email_summary
      - request_transcript
```

> **Обратите внимание:** В отличие от Google Live, провайдер OpenAI не поддерживает параметр `google_builtin_tools.google_search: true`. Поиск Google в OpenAI Realtime недоступен «из коробки», но все ваши кастомные инструменты через MCP (`mcp_hotel_*`, `mcp_whatsapp_*`) работают идентично!

---

## 5. Интеграция с Asterisk Dialplan

Для направления звонка на OpenAI Realtime необходимо изменить диалплан в Asterisk (файл `/etc/asterisk/extensions_custom.conf`).

Добавьте или измените контекст диалплана:

```ini
[from-ai-agent-openai]
exten => s,1,NoOp(AI Voice Agent - OpenAI Realtime)
exten => s,n,Set(AI_CONTEXT=demo_openai)
exten => s,n,Set(AI_PROVIDER=openai_realtime)
exten => s,n,Stasis(asterisk-ai-voice-agent)
exten => s,n,Hangup()
```

### Как это работает:
1. Переменная `AI_CONTEXT=demo_openai` сообщает `ai_engine`, что нужно загрузить prompt, greeting и набор инструментов (tools) из одноименного блока в `config/ai-agent.yaml`.
2. Переменная `AI_PROVIDER=openai_realtime` жестко задает провайдера звонка, переопределяя значение `default_provider` из файла конфигурации.

### Применение изменений:
Примените диалплан в консоли Asterisk:
```bash
asterisk -rx "dialplan reload"
```

В FreePBX создайте **Custom Destination** с таргетом `from-ai-agent-openai,s,1` и направьте на него входящий маршрут (Inbound Route) или внутренний номер (Extension).

---

## 6. Применение изменений и перезапуск

Поскольку `ai_engine` кэширует конфигурационные файлы при старте, любые ручные изменения в `ai-agent.yaml` требуют перезапуска сервиса.

Выполните команду в директории проекта:
```bash
docker compose restart ai_engine
```

---

## 7. Проверка логов и отладка звонка

Сделайте тестовый звонок и запустите мониторинг логов в реальном времени:

```bash
docker compose logs -f ai_engine
```

### На что обращать внимание в логах:

1. **Успешный выбор провайдера:**
   ```log
   AI provider override applied from channel variable | variable=AI_PROVIDER | value=openai_realtime | resolved_provider=openai_realtime | resolved_mode=full_agent
   ```
2. **Инициализация сессии веб-сокета к OpenAI:**
   ```log
   Connecting to OpenAI Realtime API | url=wss://api.openai.com/v1/realtime?model=gpt-realtime
   ```
3. **Регистрация инструментов (Tools):**
   ```log
   Stored context prompt for provider session | call_id=12345 | context=demo_openai
   Sending session.update to OpenAI | tools_count=13
   ```
4. **Вызов функции (Tool Call) во время звонка:**
   ```log
   Tool call received from OpenAI | name=mcp_weather_get_city | arguments={"city":"Moscow"}
   Executing tool | name=mcp_weather_get_city
   Sending function output back to OpenAI | tool=mcp_weather_get_city | success=True
   ```

---

## 8. Типичные ошибки и их решение

1. **Ошибка: `ConnectionClosedError` при старте звонка**
   - *Причина:* Проверьте баланс вашего аккаунта OpenAI. Realtime API работает только при наличии предоплаченного баланса (платный аккаунт Tier 1+).
   - *Причина 2:* Неверный ключ `OPENAI_API_KEY` в `.env`.

2. **Ассистент молчит, но звонок идет**
   - *Причина:* Провайдер `openai_realtime` не включен в YAML. Проверьте параметр `providers.openai_realtime.enabled` — он должен быть равен `true`.

3. **Баг с «только текстовыми» ответами (Modalities Bug)**
   - *Причина:* В редких случаях OpenAI присылает только текстовый транскрипт ответа без аудиодорожки.
   - *Решение:* Платформа AVA содержит встроенный предохранитель — если в течение 5 секунд аудио не поступает, сессия не зависает, а корректно завершается или сбрасывается.

4. **Инструменты не вызываются (ИИ «выдумывает» погоду или бронирования)**
   - *Причина:* Вы забыли скопировать блок `tools:` в `contexts.demo_openai` или указали некорректные имена инструментов.

---

## 9. Как быстро откатиться назад на Gemini Live

Если что-то пошло не так, вы можете вернуть все назад за несколько секунд:

1. В диалплане Asterisk (`/etc/asterisk/extensions_custom.conf`) верните переменные звонка:
   ```ini
   exten => s,n,Set(AI_CONTEXT=demo_google_live)
   exten => s,n,Set(AI_PROVIDER=google_live)
   ```
2. Примените диалплан:
   ```bash
   asterisk -rx "dialplan reload"
   ```
3. Для уверенности перезапустите движок: `docker compose restart ai_engine`.
   Звонки снова пойдут через Gemini Live.

---

## Что читать дальше?
* Хотите настроить модульный пайплайн, чтобы гибко менять распознавание речи (STT), LLM и синтез (TTS) отдельно друг от друга? Читайте [Гайд 2: Переход с Google Live на облачный модульный пайплайн (STT + LLM + TTS)](02-google-live-to-cloud-pipeline.md).
