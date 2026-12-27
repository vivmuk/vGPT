# vGPT

[![Venice AI](https://img.shields.io/badge/Powered%20by-Venice%20AI-0B6B5E.svg)](https://venice.ai/)
[![PWA](https://img.shields.io/badge/PWA-installable-5C6B68.svg)](#)

One chat that researches, writes, builds, draws, films, composes and speaks. Ask for
an outcome; vGPT plans the work, picks a Venice model for each part, and shows what it
makes in the conversation.

## Two ways to chat

**Agent** (default). An orchestrator model works through your request with up to 20, 50
or 100 tool calls. You never choose a model.

- The run happens on the server, so you can close the tab or lock your phone and pick
  it up again later.
- Send a message while it works to change direction.
- It asks before spending more than your threshold on one item, and stops using tools
  at your spending limit for the request.

**Direct**. Talk to any single Venice model with its full set of parameters: chat, image,
image editing, video, music, speech and transcription. *Try another model* answers the
same message with a different model so you can compare time to first token, speed and cost.

## Agent tools

| Tool | What it does |
|---|---|
| `web_search`, `read_url`, `x_search` | Research the web and X |
| `delegate` | Run several specialist agents in parallel |
| `generate_image`, `edit_image`, `process_image` | Create, edit, upscale, remove backgrounds |
| `generate_video`, `generate_music`, `text_to_speech` | Render clips, songs and narration |
| `transcribe_audio`, `analyze_media`, `read_file` | Understand what you attach |
| `create_artifact`, `edit_artifact` | Web pages and apps, documents, SVG, tables, code |
| `update_plan`, `list_models` | Track progress, look up models |

Artifacts run in a sandbox that can't reach your key or chats. Any artifact, file or whole
chat can be shared as a link and removed again from Settings.

## Run

Needs Node 22.

```bash
npm install
npm start          # http://localhost:3000
npm test           # runs against a mock Venice API, no key needed
```

| Variable | Purpose |
|---|---|
| `VENICE_API_KEY` | Optional shared key, so visitors can try vGPT without their own |
| `DATA_DIR` | Where shared links are kept. Defaults to the Railway volume if there is one, else `./.data` |
| `STORE_MAX_MB` | Disk limit for stored files (2048) |
| `SHARED_MAX_STEPS`, `SHARED_MAX_USD`, `SHARED_RUNS_PER_DAY` | Agent limits for visitors on the shared key (20, 0.5, 5) |

**On Railway, attach a volume** to the service. Without one, shared links stop working at
the next deploy.

Visitors can paste their own Venice key in Settings. It is stored in their browser and held
in server memory only while a run is using it.

## How it fits together

```
server.js            Express host and the plain Venice proxy (/api/chat, /api/image/*, …)
lib/
  agent.js           The run loop: event log, steering, approvals, budget, compaction
  router.js          Chooses the orchestrator tier and the model for each kind of media
  tools.js           Tool definitions and implementations
  venice.js          Venice client: retries, streaming, polling, model catalogue
  store.js           Working files and shares on disk
  routes.js          /api/agent/*, /api/files, /api/shares, /f/:id, /s/:id
public/
  index.html, css/, js/   The app. Mobile first, plain ES modules, no build step
  js/water.js             The lagoon (WebGL). Its level shows how far a run has gone
  share.html              Public page for shared links
  studio/                 The previous interface, still available at /studio/
test/                Agent tests and the mock Venice API
```

**Routing** has two levels. Obvious requests are sorted by rules at no cost; the rest go to a
small, fast model that returns a tier (fast, balanced or max). Models are then matched
against the live Venice catalogue, so new releases are picked up and retired ones skipped.

**Long runs** append every event to a log. The browser replays from the last event it saw
after a reload or dropped connection. When the context fills up, older steps are summarised.
The loop's design borrows ideas from
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

Chats and files live in the browser (IndexedDB). The server keeps working copies for 48
hours, plus anything you share. Runs are held in memory, so a deploy ends any in progress.

> `app/`, `constants/`, `types/` and `utils/` hold the original Expo project, which the
> deployed site doesn't use.
