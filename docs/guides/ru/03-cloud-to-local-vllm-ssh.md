# Гайд 3: Переход на локальные модели (vLLM по SSH + локальные STT/TTS)

Это руководство предназначено для начинающих разработчиков и ML-инженеров, желающих отказаться от использования платных облачных API (OpenAI/Google) и развернуть **полностью приватную систему голосового ИИ** на собственных серверах в рамках платформы **AVA (Asterisk AI Voice Agent)**. 

Мы разберем сценарий, где распознавание и синтез речи (STT/TTS) работают на сервере телефонии, а «мозг» (LLM) крутится на выделенном сервере с GPU и пробрасывается через безопасный SSH-туннель.

---

## Прочитай сначала!

> **Главное заблуждение начинающих ML-разработчиков:**
> **vLLM НЕ заменяет весь ИИ-стек!** 
> vLLM (Virtual Large Language Model) — это исключительно движок для быстрого хостинга текстовых языковых моделей (LLM). Он принимает текст и отдает текст. 
> vLLM **не умеет** принимать голос с микрофона и **не умеет** озвучивать ответы. Он закрывает **только LLM-ногу** в модульном пайплайне (STT -> **LLM** -> TTS).

---

## 1. Три сценария локальной архитектуры в AVA

Платформа AVA поддерживает три уровня локального развертывания (выберите подходящий):

| Режим (Пайплайн) | Распознавание (STT) | Мозг (LLM) | Синтез (TTS) | Требования к железу |
| :--- | :--- | :--- | :--- | :--- |
| **A. `local_hybrid`** *(Гибрид)* | Локально (Vosk) | Облако (OpenAI) | Локально (Piper) | Только CPU на сервере телефонии (от 4 ядер). Голос не покидает сервер, уходят только текстовые запросы в OpenAI. |
| **B. Локальный vLLM** *(С GPU)* | Локально (Vosk) | **Собственный GPU (vLLM по SSH)** | Локально (Piper) | Сервер телефонии (CPU) + отдельный сервер с GPU (NVIDIA RTX 3090 / A100 и т.д.) для vLLM. **(Основной фокус этого гайда)** |
| **C. Fully Local** *(Все на одном)* | Локально (Vosk) | Локально (Ollama/llama.cpp) | Локально (Piper) | Мощный сервер «все-в-одном» с GPU под Asterisk и LLM. Использует конфиг `examples/pipelines/local_only.yaml`. |

```mermaid
flowchart TD
  subgraph Telephony_Server [Сервер телефонии (Asterisk + ai_engine)]
    User[Пользователь] -->|Аудиопоток| Vosk[STT: Vosk-local]
    Vosk -->|Распознанный текст| AVA[ai_engine / PipelineRunner]
    Piper[TTS: Piper-local] -->|Синтезированное аудио| User
  end

  subgraph GPU_Server [Удаленный сервер с GPU]
    vLLM[vLLM Engine: Qwen / Llama]
  end

  subgraph SSH_Tunnel [Безопасный туннель]
    AVA -->|POST /v1/chat/completions| Port8000[Localhost Port 8000]
    Port8000 -->|Шифрованный SSH| vLLM
  end

  AVA -->|Текстовый ответ| Piper
```

---

## 2. Пошаговая настройка сценария B: vLLM по SSH-туннелю

Этот сценарий идеален, если у вас есть GPU-сервер (в локальной сети или в облаке Vast.ai / RunPod), а сервер телефонии Asterisk крутится отдельно на CPU-виртуалке.

### Шаг 1: Настройка SSH-туннеля (Port Forwarding)
Для безопасности мы не будем открывать порт vLLM наружу. Вместо этого настроим проброс портов.

На **сервере телефонии AVA** выполните команду:
```bash
ssh -N -L 8000:127.0.0.1:8000 user@gpu-server-ip
```
* **Как это работает:** Любой запрос, отправленный внутри сервера телефонии на `http://127.0.0.1:8000`, будет автоматически, в шифрованном виде, перенаправлен на порт `8000` удаленного GPU-сервера.

> **Совет для продакшена (автоподдержание туннеля):** Обычное SSH-соединение может оборваться. Настройте авто-поддержание туннеля через утилиту `autossh`:
> ```bash
> apt-get install autossh -y
> autossh -M 0 -N -o "ServerAliveInterval 30" -o "ServerAliveCountMax 3" -L 8000:127.0.0.1:8000 user@gpu-server-ip &
> ```

### Шаг 2: Запуск vLLM на GPU-сервере
На удаленном **GPU-сервере** запустите vLLM с выбранной моделью (например, Qwen2.5-7B-Instruct — она отлично говорит по-русски и поддерживает вызов функций/инструментов):

```bash
# Требуется видеокарта с объемом памяти от 16 GB VRAM
vllm serve Qwen/Qwen2.5-7B-Instruct \
  --host 127.0.0.1 \
  --port 8000 \
  --max-model-len 4096
```
Убедитесь, что vLLM успешно запустился и логирует `Uvicorn running on http://127.0.0.1:8000`.

### Шаг 3: Настройка провайдера vLLM в YAML (`config/ai-agent.yaml`)
vLLM предоставляет полностью совместимый с OpenAI API интерфейс. Поэтому мы пропишем его как провайдер типа `openai`.

Откройте `config/ai-agent.yaml` и найдите секцию `providers:`. Добавьте в нее новый блок `vllm_llm`:

```yaml
providers:
  vllm_llm:
    type: openai                  # Используем стандартный адаптер OpenAI
    enabled: true
    capabilities:
      - llm
    chat_base_url: http://127.0.0.1:8000/v1 # Запросы пойдут в локальный туннель SSH
    chat_model: Qwen/Qwen2.5-7B-Instruct    # Имя модели должно строго совпадать с запущенной в vLLM
    api_key: "not-needed"         # vLLM по умолчанию не требует ключ, но поле не должно быть пустым
    tools_enabled: true           # Разрешить модели вызывать функции/MCP-серверы
    temperature: 0.3              # Для локальных моделей лучше ставить ниже, чтобы снизить галлюцинации
    max_tokens: 150
```

### Шаг 4: Настройка локального аудио-сервера (`local_ai_server`)
Для локального распознавания (STT Vosk) и синтеза (TTS Piper) платформа AVA использует вспомогательный контейнер `local_ai_server`.

1. Убедитесь, что в `.env` включен локальный сервер:
   ```bash
   LOCAL_AI_SERVER_ENABLED=true
   ```
2. По умолчанию в `config/ai-agent.yaml` прописан адрес локального сервера:
   ```yaml
   providers:
     local_stt:
       enabled: true
       base_url: ws://127.0.0.1:8765 # Адрес контейнера local_ai_server
       type: local
     local_tts:
       enabled: true
       base_url: ws://127.0.0.1:8765
       type: local
   ```
   Если `local_ai_server` развернут на том же сервере, что и Asterisk, порт `8765` доступен внутри Docker-сети по умолчанию.

### Шаг 5: Создание пайплайна в `config/ai-agent.yaml`
Свяжем наши локальные компоненты и vLLM в один пайплайн. В секцию `pipelines:` добавьте блок `local_vllm_hybrid`:

```yaml
pipelines:
  local_vllm_hybrid:
    stt: local_stt                # Локальный Vosk STT
    llm: vllm_llm                 # Наш vLLM LLM через туннель
    tts: local_tts                # Локальный Piper TTS
    options:
      stt:
        chunk_ms: 160
        mode: stt
        stream_format: pcm16_16k
        streaming: true
      llm:
        temperature: 0.3
        max_tokens: 120
      tts:
        mode: tts
        response_timeout_sec: 30
        format:
          encoding: mulaw
          sample_rate: 8000
```

### Шаг 6: Настройка контекста звонка (Context)
Добавьте новый контекст `demo_vllm_local` в секцию `contexts:`:

```yaml
contexts:
  demo_vllm_local:
    greeting: "Здравствуйте! Я локальный голосовой помощник. Чем могу помочь?"
    profile: telephony_ulaw_8k
    pipeline: local_vllm_hybrid   # Указываем наш новый локальный пайплайн
    prompt: >
      Вы — голосовой ассистент Ава, работающий полностью локально.
      Отвечайте коротко (1-2 предложения), четко и дружелюбно.
      Принимайте звонки и вешайте трубку через инструмент hangup_call, если пользователь прощается.
    tools:
      - mcp_weather_get_city      # Пример MCP инструмента
      - hangup_call                # Сброс линии
```

---

## 3. Интеграция с Asterisk Dialplan

Добавьте новый блок в `/etc/asterisk/extensions_custom.conf`:

```ini
[from-ai-agent-vllm]
exten => s,1,NoOp(AI Voice Agent - Local vLLM Hybrid)
exten => s,n,Set(AI_CONTEXT=demo_vllm_local)
exten => s,n,Set(AI_PROVIDER=local_vllm_hybrid) # Передаем имя пайплайна
exten => s,n,Stasis(asterisk-ai-voice-agent)
exten => s,n,Hangup()
```

Примените изменения:
```bash
asterisk -rx "dialplan reload"
```

---

## 4. Применение изменений и запуск

Перезапустите движок:
```bash
docker compose restart ai_engine
```

---

## 5. Альтернатива: Локальный LLM через Ollama

Если вы хотите запустить LLM на том же физическом сервере, что и Asterisk, без использования vLLM и SSH-туннелей, используйте встроенную поддержку **Ollama**:

1. Запустите Ollama локально на сервере телефонии (порт по умолчанию `11434`).
2. Включите провайдер `ollama_llm` в `config/ai-agent.yaml`:
   ```yaml
   providers:
     ollama_llm:
       enabled: true
       base_url: http://localhost:11434
       model: llama3.2            # Любая скачанная модель (например: qwen2.5:7b-instruct)
       tools_enabled: true
       type: ollama
   ```
3. Создайте пайплайн, заменив `llm: vllm_llm` на `llm: ollama_llm`.

---

## 6. Важные ограничения локального запуска для Junior-разработчиков

При переходе на локальные модели вы должны учитывать технические компромиссы:

1. **Качество вызова функций (Tool Calling):**
   * Облачные модели (GPT-4o) идеально форматируют аргументы вызова функций.
   * Локальные модели размером менее 7B параметров часто ошибаются в синтаксисе JSON при вызове инструментов. Рекомендуется использовать модели класса **7B или 14B** (например, Qwen 2.5 или Llama 3/3.1), прошедшие тонкую настройку (Instruct/Function-calling).

2. **Задержка ответа (Latency):**
   * При использовании vLLM время генерации первого токена (TTFT) на хорошей видеокарте составляет ~100-300 мс. Однако Vosk (STT) и Piper (TTS) добавляют свои задержки. Суммарная задержка локального пайплайна составит около 1.5 - 2.5 секунд, что медленнее, чем Gemini Live, но абсолютно пригодно для большинства бизнес-задач.

3. **Загрузка GPU:**
   * Следите за потреблением памяти GPU (VRAM). При большом количестве одновременных звонков vLLM может упереться в лимиты памяти. Настраивайте параметр `--max-num-seqs` в vLLM для контроля параллельных сессий.

---

## 7. Проверка логов

Запустите мониторинг:
```bash
docker compose logs -f ai_engine
```

Ищите следующие строковые маркеры успешной работы:
* `AI pipeline selection applied ... pipeline=local_vllm_hybrid` — активация локального пайплайна.
* `[Pipeline STT] Transcribed user utterance` — Vosk распознал голос.
* `POST http://127.0.0.1:8000/v1/chat/completions` — запрос ушел в туннель к vLLM.
* `[Pipeline TTS] Synthesizing speech` — Piper озвучил текстовый ответ.

---

## 8. Как быстро вернуться на Gemini Live

В случае сбоя туннеля или перегрузки GPU, верните звонки в облако Google:
1. В `/etc/asterisk/extensions_custom.conf` измените переменные:
   ```ini
   exten => s,n,Set(AI_CONTEXT=demo_google_live)
   exten => s,n,Set(AI_PROVIDER=google_live)
   ```
2. Перезагрузите диалплан Asterisk: `asterisk -rx "dialplan reload"`.
3. Перезапустите движок: `docker compose restart ai_engine`.
