# Гайд 2: Переход с Google Live на облачный модульный пайплайн (STT + LLM + TTS)

Это руководство детально описывает процесс переключения вашего голосового ассистента в платформе **AVA (Asterisk AI Voice Agent)** с монолитного провайдера **Google Gemini Live** (`google_live`) на **модульный облачный пайплайн** (например, распознавание речи от OpenAI Whisper -> обработка логики через GPT-4o-mini -> синтез речи через OpenAI TTS).

---

## Прочитай сначала!

> **Важное напоминание о Sandbox:**
> - Веб-интерфейс Sandbox (Песочница) не использует телефонную маршрутизацию.
> - Настройки телефонии всегда прописываются в файле конфигурации `config/ai-agent.yaml` и применяются через диалплан Asterisk и перезапуск контейнера `ai_engine`.

---

## 1. Monolithic против Modular Pipelines: Ключевые различия

При переходе с Gemini Live на модульный пайплайн вы кардинально меняете логику работы ИИ во время звонка.

* **Монолитный ИИ (Google Live, OpenAI Realtime)**:
  * Единый канал связи (WebSocket).
  * Минимальная задержка (под секунду).
  * Слышит интонацию, говорит выразительно.
  * Высокая цена и жесткая привязка к одному вендору.
* **Модульный пайплайн (STT -> LLM -> TTS)**:
  * Три последовательных компонента, соединенных внутри платформы AVA.
  * *Порядок работы:* Пользователь говорит -> Аудио режется на фразы -> STT переводит в текст -> Текст идет в LLM -> LLM генерирует текстовый ответ и вызывает функции -> Ответ LLM идет в TTS -> Синтезированное аудио отправляется обратно в Asterisk.
  * *Плюсы:* Полная независимость от вендора (можно взять распознавание речи от Deepgram, логику от Groq Llama, а синтез от ElevenLabs), более дешевые модели логики (например, `gpt-4o-mini`).
  * *Минусы:* Задержка (latency) выше на 0.5 - 1.5 секунды из-за последовательного характера вызовов.

```mermaid
flowchart TD
  subgraph Pipeline_Flow [Модульный Пайплайн]
    In[Asterisk Inbound Audio] -->|Запись фразы| STT[STT: Whisper / Google / Vosk]
    STT -->|Распознанный Текст| LLM[LLM: GPT-4o-mini / Groq / Llama]
    LLM -->|Вызов функции| Tools[ToolRegistry & MCP]
    Tools -->|Результат функции| LLM
    LLM -->|Текстовый Ответ| TTS[TTS: OpenAI TTS / ElevenLabs / Piper]
    TTS -->|Синтезированное Аудио| Out[Asterisk Outbound Audio]
  end
```

---

## 2. Разбор структуры конфигурации пайплайна в AVA

Для настройки модульного пайплайна в `config/ai-agent.yaml` используются две ключевые секции:
1. `providers` — настройки отдельных адаптеров (STT, LLM, TTS).
2. `pipelines` — связывание этих адаптеров в единую цепочку.

### Как ИИ-движок понимает, что нужно запустить пайплайн, а не монолит?
Это определяется параметром `pipeline` в контексте (`context`) или переменной диалплана `AI_PROVIDER`. Если в сессии активирован пайплайн, движок запускает `PipelineRunner` из файла `src/pipelines/orchestrator.py` вместо прямой сокетной сессии провайдера.

---

## 3. Настройка переменных окружения (`.env`)

Поскольку мы будем использовать облачные API от OpenAI, убедитесь, что в файле `.env` прописан ключ:
```bash
# Ключ OpenAI (один на STT, LLM и TTS)
OPENAI_API_KEY=sk-proj-YOUR_ACTUAL_API_KEY_HERE
```

---

## 4. Пошаговая настройка в YAML (`config/ai-agent.yaml`)

Откройте `config/ai-agent.yaml` и выполните следующие настройки.

### Шаг А: Включение провайдеров STT, LLM и TTS
Найдите соответствующие блоки в секции `providers:` и переведите их параметры `enabled` в значение `true`.

```yaml
providers:
  # Настройка Speech-to-Text (Распознавание речи)
  openai_stt:
    enabled: true                 # <-- УСТАНОВИТЬ В true
    capabilities:
      - stt
    input_encoding: linear16
    input_sample_rate_hz: 16000
    stt_base_url: https://api.openai.com/v1/audio/transcriptions
    stt_model: whisper-1
    response_format: json
    temperature: 0
    request_timeout_sec: 15
    type: openai

  # Настройка Large Language Model (Обработка логики)
  openai_llm:
    capabilities:
      - llm
    chat_base_url: https://api.openai.com/v1
    chat_model: gpt-4o-mini       # <-- Самая быстрая и дешевая модель
    enabled: true                 # <-- УСТАНОВИТЬ В true
    temperature: 0.7
    max_tokens: 200
    response_timeout_sec: 30
    tools_enabled: true           # <-- КРИТИЧЕСКИ ВАЖНО ДЛЯ РАБОТЫ ИНСТРУМЕНТОВ/MCP
    type: openai

  # Настройка Text-to-Speech (Синтез речи)
  openai_tts:
    enabled: true                 # <-- УСТАНОВИТЬ В true
    capabilities:
      - tts
    response_format: wav
    target_encoding: mulaw
    target_sample_rate_hz: 8000
    tts_base_url: https://api.openai.com/v1/audio/speech
    tts_model: tts-1
    type: openai
    voice: alloy                  # Доступные голоса: alloy, echo, fabled, onyx, nova, shimmer
```

### Шаг B: Создание/Проверка связки в секции `pipelines:`
Найдите или добавьте в секцию `pipelines:` блок пайплайна `cloud_only_openai` (вы можете скопировать настройки из примера `examples/pipelines/cloud_only_openai.yaml`):

```yaml
pipelines:
  cloud_only_openai:
    stt: openai_stt
    llm: openai_llm
    tts: openai_tts
    options:
      llm:
        base_url: https://api.openai.com/v1
        max_tokens: 150
        model: gpt-4o-mini
        temperature: 0.5
      stt:
        chunk_ms: 160
        mode: stt
        stream_format: pcm16_16k
        streaming: true
      tts:
        format:
          encoding: mulaw
          sample_rate: 8000
```

### Шаг C: Настройка контекста звонка (Context) с привязкой пайплайна
Теперь создадим новый контекст звонка, который будет явно использовать этот пайплайн и иметь доступ ко всем бизнес-функциям и MCP-инструментам.

Добавьте в секцию `contexts:` новый блок `demo_cloud_openai`:

```yaml
contexts:
  demo_cloud_openai:
    greeting: >-
      Hello {caller_name}! I am Ava running on a modular OpenAI Cloud Pipeline.
      How can I assist you with your booking or database inquiries today?
    profile: telephony_ulaw_8k
    pipeline: cloud_only_openai   # <-- КРИТИЧЕСКИ ВАЖНО: Указывает, какой пайплайн использовать
    business: hotel_demo          # Привязка к PMS отелю
    prompt: >
      You are Ava, a professional voice assistant running on a modular Cloud Pipeline (STT -> LLM -> TTS).
      
      You have access to the hotel database, weather lookup, and WhatsApp CRM.
      Use your tools as soon as the caller requests any specific action.
      
      Answer in 1 to 3 short sentences. Be direct and friendly.
      
      CALL ENDING:
      - When the user says goodbye or thanks, call the hangup_call tool immediately.
    tools:
      # Набор инструментов для полной проверки возможностей:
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
      - hangup_call                # Автоматический сброс линии
      - send_email_summary
      - request_transcript
```

---

## 5. Интеграция с Asterisk Dialplan

Чтобы направить входящий звонок на модульный пайплайн, настройте диалплан в `/etc/asterisk/extensions_custom.conf`:

```ini
[from-ai-agent-pipeline]
exten => s,1,NoOp(AI Voice Agent - Cloud Pipeline)
exten => s,n,Set(AI_CONTEXT=demo_cloud_openai)
exten => s,n,Set(AI_PROVIDER=cloud_only_openai) # Указываем имя пайплайна в AI_PROVIDER
exten => s,n,Stasis(asterisk-ai-voice-agent)
exten => s,n,Hangup()
```

### Как Asterisk передает управление:
* Значение `AI_CONTEXT=demo_cloud_openai` заставит `ai_engine` подгрузить приветствие и системный промпт для пайплайна.
* Значение `AI_PROVIDER=cloud_only_openai` явно включит использование модульной схемы.

Выполните команду перезагрузки диалплана в Asterisk:
```bash
asterisk -rx "dialplan reload"
```

---

## 6. Применение изменений и перезапуск движка

Перезапустите контейнер `ai_engine` в терминале:
```bash
docker compose restart ai_engine
```

---

## 7. Логирование и проверка работы пайплайна

Запустите чтение логов:
```bash
docker compose logs -f ai_engine
```

При совершении звонка через пайплайн логи будут отличаться от монолитного режима:

1. **Разрешение пайплайна на старте сессии:**
   ```log
   AI pipeline selection applied from channel variable | variable=AI_PROVIDER | value=cloud_only_openai | pipeline=cloud_only_openai
   ```
2. **Распознавание фразы (STT):**
   ```log
   [Pipeline STT] Transcribed user utterance | text="Can you check my booking?" | duration_ms=450
   ```
3. **Запрос к LLM и выполнение функций (Tools):**
   ```log
   [Pipeline LLM] Requesting completion | model=gpt-4o-mini | prompt_length=1542
   [Tool Execution] Executing tool mcp_hotel_lookup_booking for session 1234
   [Pipeline LLM] Received response with tool outputs
   ```
4. **Озвучивание ответа (TTS):**
   ```log
   [Pipeline TTS] Synthesizing speech | text="I found your booking for room 204." | voice=alloy
   [Pipeline TTS] Synthesized audio block | size_bytes=64000 | duration=4.0s
   ```

---

## 8. Типичные ошибки и их решение

1. **ИИ отвечает текстом, но нет звука (или синтезатор речи молчит)**
   - *Причина:* Проверьте, включен ли провайдер синтеза речи `openai_tts` (`enabled: true` в секции `providers`).
   - *Причина 2:* В пайплайне указаны несовместимые кодировки аудио-вывода. Убедитесь, что `openai_tts` отдает `target_encoding: mulaw` и `target_sample_rate_hz: 8000`.

2. **ИИ «не слышит» пользователя**
   - *Причина:* Проблема в `openai_stt`. Убедитесь, что провайдер включен и ваш API-ключ валиден. Также проверьте настройки VAD на уровне Asterisk (параметры talk detection).

3. **Инструменты (Tools/MCP) не работают**
   - *Причина:* Проверьте параметр `tools_enabled: true` в настройках `openai_llm` внутри секции `providers`. Без этого флага LLM не получит схему доступных функций от `ToolRegistry` и не сможет делать вызовы функций.

4. **Задержка ответа (Latency) слишком высокая (более 4 секунд)**
   - *Причина:* Модель GPT-4o-mini обычно отвечает очень быстро. Но если вы используете тяжелые модели STT/TTS или медленный MCP-сервер, общая задержка суммируется. Проверьте скорость работы ваших MCP-серверов.

---

## 9. Как быстро вернуться на Gemini Live

Чтобы откатить систему обратно на надежный дефолтный Gemini Live:
1. Верните переменные в диалплане `/etc/asterisk/extensions_custom.conf`:
   ```ini
   exten => s,n,Set(AI_CONTEXT=demo_google_live)
   exten => s,n,Set(AI_PROVIDER=google_live)
   ```
2. Примените изменения в Asterisk: `asterisk -rx "dialplan reload"`.
3. Перезапустите движок: `docker compose restart ai_engine`.

---

## Что читать дальше?
* Хотите убрать зависимости от облачных API, уйти от тарификации за минуты и запустить полностью приватную языковую модель на собственном GPU-сервере? Читайте [Гайд 3: Переход на локальные модели (vLLM по SSH + локальные STT/TTS)](03-cloud-to-local-vllm-ssh.md).
