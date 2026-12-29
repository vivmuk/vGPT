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
- When tool calls run low it offers to add more. If you were away and it stopped at the
  limit, *Keep going* carries on with everything it already has, up to 500 calls in all.
- It asks before spending more than your threshold on one item, and stops using tools
  at your spending limit for the request.

**Swarm**. The same agent with a team: up to 8 specialists at once, spread over different
models, passing findings to each other, with one lead comparing what they bring back. It
costs more than Agent, and shares the same call and spending limits.

*More options* sets the thinking depth, media quality, lead model, spending, which tools it
may use, and instructions added to every request.

Under each answer: copy, a run report (tokens per second, tokens, cost and every model
used), and the reasoning traces as Markdown or JSON.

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

## Media & likeness

In **Settings → Media & likeness**, confirm that you have the necessary rights and permissions for reference images or likenesses, then accurately declare whether those references contain a person. This is a user attestation, not identity, age, consent, or legal verification. Provider-side restrictions still apply, including the public Seedance restriction on person-bearing inputs.

The separate **Blur images flagged as adult** preference is passed to Venice's image safe-mode control. It controls blurring, not a model's content policy; video has no equivalent safe-mode parameter. vGPT uses live model metadata, selects compatible image/video workflows, and reports provider rejections instead of retrying policy-blocked requests through other models.

**Adult content is off by default.** Turn on **Settings → Adult content** to unlock nudity and explicit adult media. Enabling requires a fresh confirmation that you are 18 or older and consent to generating adult content. Runs carry that timestamped attestation; without it, an adult media request is stopped locally before any Venice call and the assistant points you back to the setting. With it, the router prefers Venice models labelled uncensored (Lustify for stills, Qwen Edit Uncensored for edits) and passes `safe_mode: false` for that request. Provider content rules still apply. Never use it for minors, real people without consent, or non-consensual intimate imagery. The separate **Blur images flagged as adult** preference remains for non-adult requests.

Image-to-video, first/last-frame transitions, and compatible image-reference-to-video jobs send different request fields. Some specialized video workflows still require Classic Studio. The model catalog and API documentation are linked in Settings.

### Focused media regression tests

```bash
node --test test/media-routing.test.js
```

These use mocked Venice responses and do not create paid media jobs or establish compliance for a specific real-world request.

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
| `VENICE_BENCHMARK_KEY` | Optional personal inference key for unattended weekly checks. Must differ from the shared key. Setting it authorizes up to 10 DIEM per UTC month for this profile. |
| `DATA_DIR` | Where files, run logs and shared links are kept. Defaults to the Railway volume if there is one, else `./.data` |
| `STORE_MAX_MB` | Disk limit for stored files (2048) |
| `SHARED_MAX_STEPS`, `SHARED_MAX_USD`, `SHARED_RUNS_PER_DAY` | Agent limits for visitors on the shared key (20, 0.5, 5) |

**On Railway, attach a volume** to the service. Without one, a deploy
ends any run in progress and breaks shared links.

Visitors can paste their own Venice key in Settings. It is stored in their browser and held
in server memory only while a run is using it.

## How it fits together

```
server.js            Express host and the plain Venice proxy (/api/chat, /api/image/*, …)
lib/
  agent.js           The run loop: event log, checkpoints, approvals, budget, compaction
  router.js          Chooses the orchestrator tier and the model for each kind of media
  tools.js           Tool definitions and implementations
  venice.js          Venice client: retries, streaming, polling, model catalogue
  store.js           Working files, run checkpoints and shares on disk
  routes.js          /api/agent/*, /api/files, /api/shares, /f/:id, /s/:id
public/
  index.html, css/, js/   The app. Mobile first, plain ES modules, no build step
  js/turns.js             The thread: one inspectable row per thought and tool call
  fonts/                  Anybody (one wide cut) and Hanken Grotesk, both OFL
  share.html              Public page for shared links
  studio/                 The previous interface, still available at /studio/
test/                Agent tests and the mock Venice API
```

### Adaptive model routing

Open **Settings → Model dashboard** to compare results, rate models, choose routing
priorities and inspect the latest 100 changes. Speed is the default. It classifies
requests locally. Balanced, Quality and Lower cost can ask a small model to help.
The router checks task compatibility and privacy before ranking candidates. Quality
scores use catalog traits and any available synthetic checks. Measured latency
starts influencing a model's ranking after three successful calls.

Venice supplies the catalog. A visible idle tab checks for changes every five minutes.
Concurrent requests share refreshes and use the previous catalog for up to 30 minutes.
The first load and expired catalogs wait for Venice. New compatible models enter
automatic selection by default. Turn off auto-adoption to hold new IDs for manual
selection. Beta routing requires opt-in. A new API workflow or input format can
still require a code change.

Personal keys have separate profiles under `DATA_DIR/routing` (or the app's default
data directory). Profiles contain model metadata, settings, aggregate results, ratings,
change history and a benchmark ledger. They omit prompts, outputs and API keys.
Disabling learning pauses collection and ignores prior call statistics and ratings.
Shared access has no personal learning or paid checks.

**Weekly Venice checks** have a 10 DIEM monthly maximum per key. Set
`VENICE_BENCHMARK_KEY` to the personal inference key whose routing profile should
learn from the results. Use a secret environment variable, one server instance and
a persistent data volume. The server checks 30 seconds after startup, then waits
seven days between batches. An overdue run waits for the profile to be idle.
Restarting the server preserves the schedule and ledger on the volume. Use the
same key in the dashboard to see results, lower the budget or pause checks.

Other personal profiles can opt in under **Settings → Model dashboard → Routing**.
These checks run on the first visible idle heartbeat when due. Shared keys cannot
opt in. The five-minute catalog refresh stays separate from paid benchmarking.

The initial batch considers releases from the past week. Later batches consider
new or changed models and unfinished checks. Only eligible private, tool-capable
text models with published prices receive up to three synthetic prompts. Media
performance comes from actual jobs. The app checks the DIEM balance before each
request, reserves estimated costs, then reconciles Venice's reported cost. It
stops if DIEM settlement is unconfirmed. A concurrent balance change or unexpected
charge can exceed estimates or trigger provider fallback. Use provider key limits
for strict spending controls. The app ledger resets monthly at midnight UTC.

Run `node --test test/*.test.js` for regressions. To compare warm routing against
the previous implementation, export `lib/router.js` from commit `e5138cc` as
`baseline-router.cjs` and run `node scripts/bench-routing.js baseline-router.cjs`.
This synthetic test measures setup and four cached selections over 480 models.
It excludes network and generation time.

**Long runs** append every event to a log. The browser replays from the last event it saw
after a reload or dropped connection. When the context fills up, older steps are summarised.
The loop's design borrows ideas from
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

Queued video jobs are checkpointed with their queue id and model. If the server restarts
while a clip is rendering, the run resumes polling that same job (progress stays visible,
the model id is shown while it works) instead of queueing and paying for a second one.
Leaving the page does not interrupt the server run; the browser reattaches and receives
the finished file when it returns.

Chats and files live in the browser (IndexedDB). The server keeps working copies of files and
run logs for 7 days, plus anything you share. Deleting a chat deletes its run logs too.

**Leaving the page is safe.** Every reply, Direct chats included, is made on the server. Progress
is checkpointed to disk after each step, so a run also survives a deploy or crash: finished tool
calls are kept, and an interrupted one is reported to the model. Venice keys are never written to disk,
so after a restart a run on your own key continues when you reopen vGPT with that key.

**Keeping it fast.** Nothing animates at rest, streaming redraws only the paragraph being
typed, and row details are built when opened. Keep it that way: no work per frame, and
transform or opacity for motion.

> `app/`, `constants/`, `types/` and `utils/` hold the original Expo project, which the
> deployed site doesn't use.
