# AVA Server Audit

Date: 2026-04-22  
Workspace: `/Users/thefuckingdrugdilla/Desktop/AVA-AI-Voice-Agent-for-Asterisk`  
Target host: `83.136.235.18`  
Server repo path: `/root/ava`

## Purpose

This document describes the current real state of the AVA deployment on the server:

- what is actually installed and running
- how telephony is wired right now
- how Asterisk, ARI, SIP, and the AVA app fit together
- how AI providers, STT, TTS, and LLM configuration are currently defined
- what is live versus what only exists in config
- what is broken right now

Sensitive values are intentionally redacted here. Passwords, API keys, JWT secrets, and ARI credentials are not copied into this file.

## Executive Summary

As of 2026-04-22, the server is running a real manual Asterisk setup plus a real AVA checkout on commit `bbf77d6` (`улучшен звук`). This is not a FreePBX host in the normal sense. Plain Asterisk is installed and running; FreePBX does not appear to be installed at all.

The main AVA pieces are present:

- `admin_ui` container is running
- `ai_engine` container is running
- Asterisk `22.8.2` is running on the host
- SIP is listening on UDP `5060`
- ARI HTTP is listening on TCP `8088`
- AudioSocket listener exists on loopback TCP `8090`

But the whole voice-agent system is not healthy end to end, because `ai_engine` cannot authenticate to ARI. The current failure is very specific:

- Asterisk ARI user on the host: `AIAgent`
- ARI username in `/root/ava/.env`: `asterisk`
- Password in `.env` also does not match the password in `/etc/asterisk/ari_additional_custom.conf`
- Result: `ai_engine` continuously gets `401 Unauthorized` from `http://127.0.0.1:8088/ari`

There is a second configuration problem behind that:

- dialplan forces `AI_CONTEXT=default`
- context `default` declares `provider: local`
- but provider `local` is disabled in `config/ai-agent.yaml`
- `local_ai_server` container is not running
- no local AI image exists
- local model directories are empty

So even after ARI auth is fixed, the current default call path is still logically inconsistent unless the provider selection is changed.

## High-Level Architecture Right Now

```mermaid
flowchart LR
    C["SIP client / phone"] -->|"SIP to UDP 5060"| A["Asterisk 22.8.2 on host"]
    A -->|"Dialplan: extension 7000"| D["form-internal-ai context"]
    D -->|"Goto from-ai-agent,s,1"| E["from-ai-agent context"]
    E -->|"Set AI_CONTEXT=default"| F["Stasis(asterisk-ai-voice-agent)"]
    F -->|"ARI over HTTP 8088"| G["ai_engine container"]
    G -->|"AudioSocket TCP 8090"| A
    G -->|"Provider APIs"| P["Google/OpenAI/Deepgram/etc."]
    U["admin_ui container"] -->|"reads config, logs, health"| G
    U -->|"browser sandbox websocket proxy"| S["Gemini Live sandbox"]
```

Current reality:

- the Asterisk side is live
- the containers are live
- the ARI authentication between Asterisk and `ai_engine` is broken
- the configured default AI path points to local components that are not actually present

## 1. Host and Deployment Snapshot

### 1.1 Server basics

- Hostname: `kazimagomedovmevlud.fvds.ru`
- OS: `Ubuntu 24.04.4 LTS`
- Inspection date on host: `Wed Apr 22 16:45:11 MSK 2026`
- Repository path: `/root/ava`

### 1.2 Current server repo state

Server checkout is on the same recent custom commit chain as local:

- `bbf77d6` `улучшен звук`
- `7fc6321` `gemini live санбокс`
- `f7600e6` `(fixed)setup wizard не падает`

This matters because the server already contains your latest sandbox-related changes. This is not an old deployment anymore.

### 1.3 Dirty working tree on the server

The checkout is not clean. Local changes and generated artifacts exist on the server:

- modified: `docker-compose.yml`
- modified: `preflight.sh`
- generated backups: `.env.bak.*`
- generated backups: `config/ai-agent.yaml.bak.*`
- generated: `data/asterisk_status.json`
- generated: `docker-compose.yml.save`

Actual diff observed:

- `docker-compose.yml`: one small formatting change around `HEALTH_BIND_HOST=0.0.0.0`
- `preflight.sh`: mode changed to executable

So the dirty state is mostly from backups and local runtime/operator activity, not from a major custom fork in code.

## 2. What Is Running

### 2.1 System services

Active services observed:

- `docker`: active
- `asterisk`: active
- `caddy`: active

Not found / not active in ways consistent with FreePBX:

- no `apache2` service in use
- no `mariadb` service in use
- no `mysql` service in use
- no `fwconsole`

### 2.2 Processes

Observed processes of interest:

- `caddy`
- `dockerd`
- `uvicorn` inside `admin_ui`
- host Asterisk process:
  - `/usr/sbin/asterisk -U asterisk -G asterisk`

This confirms Asterisk is truly alive now, not just "systemd says active".

### 2.3 Docker containers

Running containers:

- `ai_engine`
- `admin_ui`
- `xray-client`

Stopped container:

- `antigravity-ls`

Not running:

- `local_ai_server`

Relevant built images present:

- `asterisk-ai-voice-agent-ai-engine:latest`
- `asterisk-ai-voice-agent-admin-ui:latest`
- `asterisk-ai-voice-agent-updater:sha-bbf77d6554bf`

Missing image:

- no built `asterisk-ai-voice-agent-local-ai-server` image was found

This is important because both `local` and `local_hybrid` depend on the local AI side being available.

## 3. Network Exposure and Edge Routing

### 3.1 Open/listening ports

Observed listeners:

- `22/tcp` SSH
- `80/tcp` Caddy
- `443/tcp` Caddy
- `3003/tcp` Admin UI published via Docker
- `5060/udp` Asterisk SIP
- `8088/tcp` Asterisk ARI/HTTP
- `8090/tcp` loopback AudioSocket listener from AVA

Not listening:

- `18080/udp` ExternalMedia RTP was not active at inspection time

This matches the app health response showing:

- `audio_transport: audiosocket`
- `ari_connected: false`
- `rtp_server_running: false`

### 3.2 Reverse proxy

Current `/etc/caddy/Caddyfile` defines:

- `meludtech.tech` -> static site from `/var/www/meludtech`
- `ai.meludtech.tech` -> reverse proxy to `localhost:3003`

Interpretation:

- `ai.meludtech.tech` is the clean domain for the Admin UI
- port `3003` is also directly published to the public network

### 3.3 Firewall

`ufw` is active and currently allows:

- `22/tcp`
- `80/tcp`
- `443`
- `5060/udp`
- `10000:20000/udp`
- `5080/tcp`
- `5188/tcp`

Interesting detail:

- `3003/tcp` is not explicitly allowed by `ufw`, but it is reachable because Docker published it and Docker's iptables integration bypasses normal `ufw` expectations in many setups.

## 4. FreePBX Status

FreePBX does **not** appear to be installed on this host.

Checked markers:

- `/etc/freepbx.conf` -> missing
- `/var/www/html/admin` -> missing
- `/usr/sbin/fwconsole` -> missing

Conclusion:

- this is not a functioning FreePBX deployment
- this is a host with plain Asterisk plus a manual SIP/dialplan setup

So the statement "FreePBX is there" is not supported by the actual machine state during inspection.

## 5. Telephony Stack Right Now

## 5.1 Asterisk version and modules

Asterisk version:

- `Asterisk 22.8.2`

Loaded and running modules confirmed:

- `res_ari_applications.so`
- `app_audiosocket.so`
- `res_stasis.so`
- `chan_pjsip.so`

This is a healthy telephony base for AVA integration.

### 5.2 SIP transport

From `/etc/asterisk/pjsip_custom.conf`:

- transport name: `transport-udp`
- protocol: `udp`
- bind: `0.0.0.0:5060`
- `external_signaling_address=83.136.235.18`
- `external_media_address=83.136.235.18`

Interpretation:

- remote SIP clients are expected to register to public IP `83.136.235.18`
- NAT-related public addressing has been manually set

### 5.3 Defined SIP endpoints

Defined PJSIP endpoints:

- `6000`
- `6001`
- `6002`
- `6003`
- `7000`

All were `Unavailable` at inspection time, meaning:

- the endpoints exist
- no SIP client was currently registered to them

### 5.4 Dialplan currently used for AI

Current `/etc/asterisk/extensions_custom.conf`:

```asterisk
[from-ai-agent]
exten => s,1,NoOp(AI Agent)
 same => n,Set(AI_CONTEXT=default)
 same => n,Stasis(asterisk-ai-voice-agent)
 same => n,Hangup()

[from-internal]
exten => _600X,1,NoOp(Internal call to ${EXTEN})
 same => n,Dial(PJSIP/${EXTEN},20)
 same => n,Voicemail(${EXTEN}@default,u)
 same => n,Hangup()

[form-internal-ai]
exten => 7000,1,NoOp(Call to AI Agent)
 same => n,Goto(from-ai-agent,s,1)
```

### 5.5 Current telephony call flow

The intended current flow is:

1. SIP client registers as extension `7000` capable endpoint or calls extension `7000`.
2. Asterisk receives the call on `7000`.
3. That endpoint uses dialplan context `form-internal-ai`.
4. `form-internal-ai` jumps to `from-ai-agent,s,1`.
5. `from-ai-agent` sets `AI_CONTEXT=default`.
6. Asterisk hands the call into `Stasis(asterisk-ai-voice-agent)`.
7. AVA `ai_engine` is supposed to pick up the call over ARI.
8. Media path is expected to use AudioSocket on `127.0.0.1:8090`.

Right now the handoff breaks at step 7 because `ai_engine` cannot authenticate to ARI.

## 6. Asterisk ARI Configuration

### 6.1 HTTP and ARI listener

`/etc/asterisk/http.conf`:

- `enabled=yes`
- `bindaddr=0.0.0.0`
- `bindport=8088`

`/etc/asterisk/ari.conf`:

- `enabled = yes`
- includes `/etc/asterisk/ari_additional_custom.conf`

### 6.2 Actual ARI user configured on host

`/etc/asterisk/ari_additional_custom.conf` currently contains:

- ARI user section name: `AIAgent`
- `read_only = no`
- password is present and stored as `plain`

### 6.3 Runtime check from the host

Direct curl to local ARI with the credentials from `/root/ava/.env` returned:

- `HTTP/1.1 401 Unauthorized`

That proves the failure is not network reachability. It is a credentials mismatch.

## 7. AVA Runtime Health

### 7.1 Admin UI

`admin_ui` health:

```json
{"status":"healthy"}
```

This means the admin container and its web UI are up.

### 7.2 AI engine

Current `ai_engine` health:

- status: `degraded`
- `ari_connected: false`
- `rtp_server_running: false`
- `audio_transport: audiosocket`
- `providers.google_live.ready: true`
- no active calls

This is the single most accurate runtime summary of the current AVA state.

### 7.3 Root cause of current degradation

Observed from logs:

- repeated attempts to connect to `http://127.0.0.1:8088/ari`
- repeated failures:
  - `Failed to connect to ARI HTTP endpoint. Status: 401`

This is not intermittent. It is continuous and deterministic.

## 8. ARI Credential Mismatch

This is the main live blocker.

### 8.1 What the app expects

From `/root/ava/.env`:

- `ASTERISK_HOST=127.0.0.1`
- `ASTERISK_ARI_PORT=8088`
- `ASTERISK_ARI_SCHEME=http`
- username from env: `asterisk`

### 8.2 What Asterisk is actually configured with

From `/etc/asterisk/ari_additional_custom.conf`:

- ARI user section: `AIAgent`

### 8.3 Direct comparison

Observed checks:

- `USER_MATCH=no`
- `PASS_MATCH=no`

So both username and password are mismatched between:

- `/root/ava/.env`
- `/etc/asterisk/ari_additional_custom.conf`

### 8.4 Practical consequence

The server has a live Asterisk, a live ARI endpoint, and a live AVA engine, but they do not trust each other. That is why:

- `Stasis` integration cannot work
- `ari_connected` stays false
- AVA cannot control or answer calls

## 9. Current AI Provider and Pipeline Configuration

## 9.1 Safe environment values

Observed non-secret values in `.env`:

- `ASTERISK_HOST=127.0.0.1`
- `ASTERISK_ARI_PORT=8088`
- `ASTERISK_ARI_SCHEME=http`
- `ASTERISK_ARI_SSL_VERIFY=true`
- `LOCAL_WS_URL=ws://127.0.0.1:8765`
- `LOCAL_WS_HOST=127.0.0.1`
- `LOCAL_WS_PORT=8765`
- `LOCAL_WS_CONNECT_TIMEOUT=2.0`
- `LOCAL_WS_RESPONSE_TIMEOUT=5.0`
- `LOCAL_WS_CHUNK_MS=320`
- `LOCAL_TOOL_CALL_POLICY=auto`
- `LOCAL_TOOL_GATEWAY_ENABLED=true`
- `LOCAL_LOG_LEVEL=INFO`
- `LOCAL_DEBUG=0`
- `LOCAL_STT_BACKEND=vosk`
- `LOCAL_TTS_BACKEND=piper`
- `ASTERISK_RECORDING_PATH=/var/spool/asterisk/monitor`
- `TZ=America/Phoenix`

Also confirmed present but redacted:

- `OPENAI_API_KEY`
- `DEEPGRAM_API_KEY`
- `GOOGLE_API_KEY`
- `ELEVENLABS_API_KEY`
- JWT and local websocket auth token

### 9.2 Global AVA mode from `config/ai-agent.yaml`

Important top-level values:

- `audio_transport: audiosocket`
- `default_provider: local_hybrid`
- `active_pipeline: null`

Meaning:

- media transport is expected to use AudioSocket, not RTP ExternalMedia
- if nothing else overrides provider selection, the system falls back to the `local_hybrid` pipeline

### 9.3 The default context actually used by dialplan

Dialplan explicitly sets:

- `AI_CONTEXT=default`

Current `contexts.default`:

- `greeting: Hello`
- `profile: telephony_ulaw_8k`
- `provider: local`
- tools:
  - `hangup_call`

This is extremely important.

By the documented precedence in the repo:

1. `AI_PROVIDER`
2. context `provider`
3. `default_provider`

Because the dialplan sets `AI_CONTEXT=default` and does **not** set `AI_PROVIDER`, the `default` context's own `provider: local` likely wins over the global `default_provider: local_hybrid`.

That means the server appears to be **intending** to route normal AI calls through the full local provider, not through Google Live and not through `local_hybrid`.

### 9.4 Why that current default path is inconsistent

Provider block `local` currently says:

- `enabled: false`
- base URL points to `ws://127.0.0.1:8765`
- local STT/TTS/LLM paths point to model files that are not actually present

At the same time:

- `local_ai_server` container is not running
- there is no `local_ai_server` image built
- local model folders are empty

So the current default context points to a provider path that is not actually deployable right now.

## 10. Cloud/Realtime Provider Blocks Present

### 10.1 Google Live

`google_live` is the most prepared cloud provider in the current runtime:

- `enabled: true`
- API key present
- runtime health reports `providers.google_live.ready: true`
- model: `gemini-2.5-flash-native-audio-latest`
- input telephony side: `ulaw` 8 kHz
- provider input side: `linear16` 16 kHz
- provider output: `linear16` 24 kHz
- target output back to telephony: `ulaw` 8 kHz
- voice: `Aoede`

This is a full speech-to-speech provider.

### 10.2 Deepgram

`deepgram` block exists, but:

- `enabled: false`
- model: `nova-2`
- TTS model: `aura-2-thalia-en`

It is configured in YAML but not currently enabled.

### 10.3 OpenAI Realtime

`openai_realtime` block exists, but:

- `enabled: false`
- model: `gpt-4o-realtime-preview-2024-12-17`
- response modalities: audio and text
- target output back to telephony: `mulaw` 8 kHz

Again, configured but not active.

### 10.4 ElevenLabs full agent

`elevenlabs_agent` block exists, but:

- `enabled: false`

So it is available in config but inactive.

## 11. Local and Hybrid AI Path

### 11.1 `local_hybrid` pipeline

Defined as:

- STT: `local_stt`
- LLM: `openai_llm`
- TTS: `local_tts`

Pipeline options:

- LLM model: `gpt-4o-mini`
- LLM base URL: `https://api.openai.com/v1`
- TTS format back to telephony: `mulaw` `8000`
- STT stream format: `pcm16_16k`

Interpretation:

- transcription and speech synthesis are intended to happen through the local websocket server
- text generation is intended to happen in OpenAI cloud

### 11.2 Components referenced by `local_hybrid`

`local_stt`:

- `enabled: false`
- backend: `vosk`
- model path: `models/stt/vosk-model-en-us-0.22`
- websocket target: `ws://127.0.0.1:8765`

`local_tts`:

- `enabled: false`
- voice path: `models/tts/en_US-lessac-medium.onnx`
- websocket target: `ws://127.0.0.1:8765`

`openai_llm`:

- `enabled: false`
- API key present in env
- model: `gpt-4o-mini`

Important note:

The pipeline definition exists even if individual component blocks are marked `enabled: false`. That usually means the config structure is present, but the runtime still depends on the corresponding provider path and service availability. In this installation, the local websocket server side is completely absent, so the hybrid path is not actually operational.

### 11.3 Local model storage state

Current model directories exist but are empty:

- `models/stt`
- `models/tts`
- `models/llm`
- `models/kroko`

No actual model files were present during inspection.

### 11.4 Local AI server state

Current facts:

- `local_ai_server` container is not running
- no `local_ai_server` image was found
- `LOCAL_WS_URL` still points to `ws://127.0.0.1:8765`

So every config branch that depends on local websocket inference is currently incomplete.

## 12. Audio Transport Details

### 12.1 Current configured transport

AVA health reports:

- `audio_transport: audiosocket`

And config shows:

- AudioSocket bind host: `127.0.0.1`
- AudioSocket port: `8090`

Interpretation:

- Asterisk and `ai_engine` are expected to exchange live audio over loopback AudioSocket
- This is consistent with a co-located deployment on the same host

### 12.2 ExternalMedia RTP

Config still contains:

- `external_media.rtp_port: 18080`
- `port_range: 18080:18099`

But health shows:

- `rtp_server_running: false`

So RTP ExternalMedia is configured as a possibility, not the active transport at this moment.

## 13. Preflight Manifest vs Live Reality

There is a stale/generated file:

- `/root/ava/data/asterisk_status.json`

Timestamp in that file:

- `2026-04-16T07:26:17Z`

The manifest says:

- ARI user not found
- modules not loaded

But live inspection on 2026-04-22 proved:

- ARI user exists (`AIAgent`)
- modules `res_ari_applications`, `app_audiosocket`, `res_stasis`, `chan_pjsip` are loaded

Conclusion:

- `data/asterisk_status.json` is stale and should not be trusted as a source of current live truth
- live CLI checks are more accurate

## 14. Sandbox / Gemini Live Changes

The recent sandbox feature from your branch is present on the server because the repo is already at commit `bbf77d6`.

Server code includes:

- backend websocket proxy in `admin_ui/backend/main.py`
- frontend sandbox page in `admin_ui/frontend/web/src/pages/SandboxPage.jsx`

### 14.1 What sandbox does conceptually

It is not the SIP telephony path.

It is a browser-side realtime voice test path:

1. Browser captures microphone audio.
2. Browser opens websocket to `/api/sandbox-ws`.
3. Admin UI backend proxies that websocket to Google Gemini Live.
4. Browser sends PCM audio.
5. Google returns generated audio.
6. Browser plays returned audio.

This is a separate diagnostic / demo surface, not the Asterisk call flow.

### 14.2 Current sandbox runtime note

Admin UI logs show a recent sandbox attempt failing with:

- Google websocket close code `1007`
- reason: `User location is not supported for the API use.`

Meaning:

- sandbox code is deployed
- a real sandbox attempt happened recently
- that attempt did not succeed because of Google-side location/region eligibility, not because the code path was missing

## 15. What the Server URLs Actually Mean

### 15.1 `http://83.136.235.18:3003`

This is the Admin UI for AVA.

It is backed by:

- Docker published port `3003:3003`
- `admin_ui` container

### 15.2 `ai.meludtech.tech`

This is also the Admin UI, but through Caddy:

- `ai.meludtech.tech -> reverse_proxy localhost:3003`

### 15.3 `http://83.136.235.18`

This is **not** FreePBX according to the server state I inspected.

Instead:

- host web traffic is handled by Caddy
- Caddy serves a static site for `meludtech.tech`
- no FreePBX installation markers exist on the host

So the statement "`http://83.136.235.18` is FreePBX admin panel" does not match the actual deployment currently present on the machine.

## 16. Operational Risks and Misalignments

### 16.1 ARI auth is broken

This is the main live blocker.

- Asterisk is alive
- ARI is alive
- AVA is alive
- but `ai_engine` cannot authenticate to ARI

### 16.2 Default provider path is contradictory

Current call path likely resolves to `provider: local` because:

- dialplan sets `AI_CONTEXT=default`
- `contexts.default.provider = local`

But:

- `local` provider is disabled
- `local_ai_server` is absent
- model directories are empty

### 16.3 `default_provider` and dialplan are out of sync

Global config says:

- `default_provider: local_hybrid`

But dialplan/context combination effectively steers toward:

- `local`

This mismatch will create confusion even after ARI auth is fixed.

### 16.4 Published Admin UI is public

`admin_ui` is directly published on `0.0.0.0:3003`.

This means:

- the AVA admin panel is reachable without going through only the reverse proxy/domain path
- it should be considered internet-exposed

## 17. Most Likely Intended Architecture vs Actual Architecture

### Intended

The current server appears to be aiming for:

- plain host Asterisk
- AVA containers in `/root/ava`
- SIP extensions `6000-6003`
- AI extension `7000`
- ARI control via Asterisk HTTP `8088`
- AudioSocket media on `8090`
- optionally local AI or Google Live depending on context/provider selection

### Actual

What is actually working right now:

- host Asterisk
- SIP transport
- SIP endpoints defined
- ARI listener
- Admin UI
- ai_engine process
- Google Live config present and runtime-ready

What is not working:

- ARI authentication from `ai_engine`
- any real AVA call control
- local AI stack
- FreePBX, because it is not installed

## 18. Recommended Fix Order

This section is included because it directly follows from the observed state.

### 18.1 First fix: ARI credentials

Align one of these:

- `/root/ava/.env`
- `/etc/asterisk/ari_additional_custom.conf`

They currently disagree on both username and password.

After alignment:

- restart Asterisk if needed
- restart `ai_engine`
- confirm `curl /ari/asterisk/info` with AVA creds returns `200`
- confirm `http://127.0.0.1:15000/health` shows `ari_connected: true`

### 18.2 Second fix: choose one real provider strategy

Right now the simplest realistic options are:

- use `google_live`
- or finish the local stack

Given the current server state, `google_live` is the easiest because:

- key exists
- provider block is enabled
- runtime says `ready: true`

### 18.3 Third fix: align dialplan and config precedence

If you want Google Live for `7000`, the cleanest path is:

- either set `AI_PROVIDER=google_live` in dialplan before `Stasis()`
- or change `contexts.default.provider` away from `local`

Right now the dialplan and YAML do not point at the same intended runtime.

### 18.4 Fourth fix: only pursue local mode if you really want on-prem audio

If you want local or local-hybrid:

- build and run `local_ai_server`
- populate `models/stt`, `models/tts`, `models/llm`
- enable the corresponding local provider blocks
- verify websocket server on `127.0.0.1:8765`

Until then, local mode is only half-configured.

## 19. Bottom Line

The server is not empty and not fake. A real Asterisk + AVA installation exists and a lot of the telephony groundwork has already been done manually:

- Asterisk is installed and running
- SIP is configured
- ARI is configured
- dialplan for AI extension `7000` exists
- AVA repo is deployed at your latest custom commit
- Admin UI and AI engine are both up

But the installation is currently stuck in a partially configured state:

- ARI auth mismatch blocks all real call control
- the default context points to a disabled/missing local provider path
- FreePBX is not actually present
- the sandbox is deployed but recent Google test attempts failed for location/eligibility reasons

If someone says "Asterisk is raised there", that is basically true.

If someone says "the whole AVA phone agent is fully working there", that is false as of this audit.
