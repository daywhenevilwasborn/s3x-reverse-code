# S3X REVERSE

The inner layer of S3X: a personal Windows control center (formerly S3X DESK) for leads and
outreach, projects and orders, tasks, the content plan, memory, signals, and the Eye — an
assistant that proposes, and acts on its own only where the step is internal and reversible.
Electron + Vite + React 19 + TypeScript (strict), SQLite in the main process, UI in Russian,
every colour and metric driven by design tokens (`src/renderer/styles/tokens.css`).

| Summary | A layer | Leads |
| --- | --- | --- |
| ![summary](docs/reverse/01a-summary-idle.png) | ![layer](docs/reverse/02-layer.png) | ![leads](docs/reverse/03-leads.png) |

| Anomaly | Memory | The Eye |
| --- | --- | --- |
| ![anomaly](docs/reverse/01b-summary-anomaly.png) | ![memory](docs/reverse/04-memory-graph.png) | ![dock](docs/reverse/05-dock.png) |

| Signal log | Toast |
| --- | --- |
| ![log](docs/reverse/07-signal-log.png) | ![toast](docs/reverse/06-toast.png) |

## What the REVERSE layer adds

* **Shell and Eye.** Spatial page transitions, a log-style system line, readouts, an Eye that
  reflects the app state (sleep / idle / alert; the tray icon follows). The app name lives in one
  constant, `src/shared/brand.ts`, plus `src/renderer/i18n/ru.ts`.
* **Summary scene.** Your real data as a graph: projects, leads, tasks, signals; layers you can
  descend into; threads and pulses on events; anomalies in violet; a dense list view when WebGL is
  unavailable, under reduced motion, or by toggle (`Список`). The scene pauses when hidden and does
  not re-render React per frame.
* **The Eye dock** (`Ctrl+J`): chat, proposals, and the decision journal. *Autonomy* (Settings →
  Глаз, 0–4) decides what the Eye may do alone: only reversible internal steps (a task, a note, a
  signal draft, a status tweak), each logged with Undo. Anything outbound waits for a click at every level.
* **Memory graph.** Point Settings → Глаз → vault at a folder of Markdown notes: `[[wikilinks]]`
  (aliases, headings), frontmatter, `#tags`; unresolved links as ghost nodes, backlinks, local graph
  with depth 1–3 or the whole constellation, filters, search, drag/pin, preview card, edit with an
  explicit Save (a `.bak` copy is written first), folder watching. Frontmatter `desk: lead:12` links
  a note to a lead or project; those notes show up in the drawers. Desk's own notes stay as a
  second tab.
* **Signal log.** A numbered log (001…) with platform, model, sign, text, photo path and status;
  lint for the same model twice in a row in a thread and for a sign that does not match the model;
  the Eye can draft the next entry. The app never publishes anything.
* **Lead import.** CSV or JSON, column-mapping step, dry run, dedupe by url or name + city.
* **Toast window.** A custom notification window instead of the system toast.

Multi-user is not built; the note is in [docs/reverse/MULTIUSER.md](docs/reverse/MULTIUSER.md).
What is done and what is not: [docs/reverse/REPORT.md](docs/reverse/REPORT.md).

## Quick start

Requirements: Windows 11, Node 24 (Node ≥ 22.12 works too).

```bash
npm install          # no compiler, Python or VS Build Tools needed (see .npmrc)
npm run dev          # Electron + Vite dev server with HMR (first run downloads the Electron binary)
npm test             # Vitest: 172 tests, including the eval suite against the mock provider
npm run preview:web  # the renderer in a browser over the real modules (demo data), for visual checks
npm run typecheck    # tsc for main/preload/shared and for the renderer
npm run build        # typecheck + bundle into out/
npm run evals        # system-voice evals (mock by default, any provider via env, see below)
npm run start        # run the built app (electron-vite preview)
npm run dist:win     # optional: NSIS installer + portable exe into release/<version>/
```

After the first start: **Настройки → Данные → «Загрузить демо-данные»** fills every module with
realistic records (and «Удалить демо-данные» removes exactly those rows again).

Keyboard: `Ctrl+K` command palette (screens, «Новый лид», «Новая задача», «Следующий лид», search
across all modules), `Ctrl+N` quick add (natural-language task, lead or note), `Ctrl+1…9` screens,
`Ctrl+S` saves a note, `Esc` closes overlays.

## Architecture

```mermaid
flowchart LR
  subgraph R["Renderer — sandbox, contextIsolation, strict CSP"]
    UI["Screens<br/>src/modules/*/ui.tsx"] --> Client["typed client<br/>renderer/lib/api.ts"]
    Store["Zustand stores<br/>nav · ui · app"] --- UI
  end

  Client -- "window.desk.invoke(channel, input)" --> P["preload/index.ts<br/>one invoke channel, no Node"]
  P -- "ipcMain.handle('desk:invoke')<br/>sender frame checked" --> Router

  subgraph M["Main process"]
    Router["IPC router<br/>zod-validated contracts"] --> Svc["Module services<br/>src/modules/*/main.ts"]
    Svc --> DB[("SQLite · better-sqlite3<br/>WAL · FTS5 · schema_version")]
    Svc -- "write / outbound requests" --> Q["ConfirmedAction queue<br/>pending_actions"]
    Q -- "executes only on a click in the UI" --> Out["Discord webhook"]
    Sched["Scheduler, every 60 s"] --> Toast["Windows toasts"]
    Svc -- "reminders()" --> Sched
    Feed["HTTPS feed poller"] --> Sig["signals"]
    Hook["127.0.0.1 webhook<br/>X-S3X-Secret"] --> Sig
    Voice["System voice<br/>ChatProvider · persona.md · guardrails"] --> Tools["read-only tools<br/>separate read-only connection"]
    Tools --> DB
    Voice -- "propose_action" --> Q
    Sec["secrets.json<br/>safeStorage / DPAPI"]
    Tray["Tray · close to tray · autostart"]
  end

  M -- "desk:event<br/>data:changed · actions · nav:goto · theme" --> P
```

* **Main process** (`src/main`) owns everything with side effects: the database, files, network,
  notifications, tray, secrets. `core/bootstrap.ts` runs the migrations, wires the services into
  one `AppContext`, registers action kinds and IPC handlers of every module.
* **Preload** (`src/preload/index.ts`, 1.3 kB, sandboxed) exposes only
  `window.desk = { invoke(channel, input), onEvent(listener), platform }`.
* **Renderer** (`src/renderer`) is plain React + Zustand; a screen is a module's `ui.tsx`.
  Data is fetched through typed clients and refreshed when the main process broadcasts
  `data:changed` for a namespace (every successful mutation does).
* **Shared** (`src/shared`) holds the IPC contract helpers, domain enums, zod building blocks,
  settings schema, dates/CSV/markdown helpers — no Node or DOM APIs.

### Data folder

Default: `%APPDATA%\S3X DESK` (Electron `userData`). Settings → Данные can move it; the choice is
stored in `<userData>\location.json`.

| file | content |
| --- | --- |
| `desk.db` (+ `-wal`, `-shm`) | everything, SQLite in WAL mode |
| `theme.json` | theme-lab overrides of `tokens.css` |
| `persona.md` | system prompt of the assistant, seeded from `resources/persona.default.md` |
| `secrets.json` | safeStorage (DPAPI) ciphertext of API key / webhook URLs / feed token |
| `desk.log` | log, secrets redacted, rotated at 1 MB |

## Modules

Every feature is an isolated folder `src/modules/<id>/`:

```
contract.ts      typed IPC contract (zod input schemas + output types), shared by both halves
migrations/      plain SQL: 001_<name>.sql, 002_… (versions tracked per module)
service.ts       main-process logic over SQLite
main.ts          MainModule: migrations, IPC handlers, action kinds, assistant tools,
                 dashboard counters/meters/deadlines, reminders, search, demo data
ui.tsx           UiModule: nav title, Screen, Ctrl+K commands
*.test.ts        tests (pure logic + the module through the real router and SQLite)
```

`src/modules/index.ts` is the registry — **one line per module**; order = navigation order =
migration order. Main and renderer pick up `main.ts` / `ui.tsx` of the listed modules through
`import.meta.glob`, so adding or removing a module touches only that list. Migrations are applied
per module and recorded in `schema_version(module, version)`; an app older than its database
refuses to start instead of corrupting data. Cross-module references are soft (e.g. `tasks.project_id`
has no foreign key; the tasks service joins `projects` only when that module is present).

| id | screen | what it does |
| --- | --- | --- |
| `dashboard` | Сводка | counters (leads to contact today, follow-ups due, pending confirmations, open tasks, new signals), outreach limit meters, activity log, deadlines ±14 days |
| `leads` | Лиды | table, filters, search, CSV/JSON import with column mapping and dry run, CSV export, daily limits, «Следующий лид» workflow, follow-up scheduler |
| `templates` | Шаблоны | templates with variants per language (pl/en/ru), placeholders, live preview, 3 seeded examples |
| `projects` | Проекты | projects/orders, clients, stages, price + currency, deadline, links, payment status, invoice note, timeline |
| `tasks` | Задачи | quick add with Russian natural language, priorities, project link, daily/weekly repeat, Today / Upcoming / All / Done |
| `content` | Контент | month calendar + list per platform, statuses, attached local files, user-managed signal numbers |
| `notes` | Память | Markdown vault graph (wikilinks, backlinks, local/global, preview/edit with `.bak`), plus Desk notes with tags, FTS5 search, private notes |
| `signals` | Сигналы | inbox of feed/webhook events, numbered signal log with lint, pending confirmations, source status, Discord composer |
| `system` | Система | assistant chat, tool trace, proposals, error log, tool list |
| `settings` | Настройки | limits, notifications, tray/autostart, feeds, secrets, assistant, persona, theme lab, data (folder, backup, demo), about |

### How to add a module

1. Create `src/modules/invoices/` with:
   * `contract.ts` — `export const invoicesContract = defineContract('invoices', { list: query(NoInput).returns<Invoice[]>(), … })`
   * `migrations/001_invoices.sql` — `CREATE TABLE invoices (…);`
   * `main.ts` —
     ```ts
     const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));
     export default defineModule({ id: 'invoices', migrations, ipc: (ctx) => [implement(invoicesContract, { list: () => … })] });
     ```
   * `ui.tsx` — `export default defineUi({ id: 'invoices', title: ru.nav.invoices, Screen })`
2. Add the labels to `src/renderer/i18n/ru.ts`.
3. Add `'invoices',` to `MODULES` in `src/modules/index.ts`. Done — nav entry, IPC, migrations,
   palette commands, dashboard/search/reminder hooks are picked up automatically.

## Outreach logic (pure, tested: `src/modules/leads/followup.ts`, `limits.ts`)

* **Daily limits** per channel, defaults: facebook 3 (DMs), instagram 3, email 6, useme 5,
  other 5 — editable. Every message marked as sent (first message or follow-up) counts for the
  local calendar day. «Отметить отправленным» refuses when the limit is reached.
* **Следующий лид** picks due follow-ups first (oldest due date), then queued leads in queue
  order, skipping channels that hit today's limit; it reports «лимит исчерпан» vs «очередь пуста».
* The message comes from the best template (same purpose, lead language, channel-specific before
  generic; another language only as a flagged fallback). Variants rotate least-recently-used and
  the variant used for the previous message of that template is never picked again back-to-back.
  Empty placeholders stay visible (`{city}`) and are reported. Buttons: **Копировать текст**,
  **Открыть страницу**, **Отметить отправленным**, **Пропустить**. The app never sends anything.
* **Follow-ups**: follow-up 1 is due 4 days after the first message, follow-up 2 is due 9 days
  after follow-up 1 (offsets count from the previous contact; configurable list). After the last
  follow-up the lead waits 7 days for a reply, then cools down: status `paused` with
  `cooldown_until` (+30 days). Any reply-like status stops the sequence; re-queueing restarts it.

## Security

* `BrowserWindow`: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`,
  `webSecurity: true`, devtools only in dev; frameless window with a custom titlebar.
* Strict CSP in the production HTML (`default-src 'none'; script-src 'self'; style-src 'self'; …`),
  a relaxed one only for the Vite dev server. No `eval`: zod runs in `jitless` mode.
* All permission requests denied; new windows denied; navigation away from the app blocked; external
  links go to the default browser via `shell.openExternal` after an http(s) check; `<webview>` blocked.
* One IPC channel; the main process checks the sender frame URL, the channel name and validates
  every input with zod before any handler runs; errors return as typed envelopes, internal
  details stay in the log.
* Secrets (assistant API key, Discord webhook URL, feed URL + token, webhook secret) are encrypted
  with Electron `safeStorage` into `secrets.json` — never stored in SQLite, never logged (the logger
  redacts known values), never returned to the renderer (only "set / not set"). If OS encryption is
  unavailable they are not stored at all.
* **ConfirmedAction** (`src/main/core/actions.ts`): everything that reaches the outside world
  (Discord post) or that the assistant wants to change (create a task/note/lead, change a lead
  status, a project stage, a post status) is an action kind with a zod payload schema. Proposals
  are stored as `pending`, shown in the titlebar badge, the pending drawer, Сигналы and next to
  the assistant's answer, and run only through the `actions.confirm` IPC handler — a click.
  The assistant's tool layer has no access to the queue except `propose`.
* Assistant tools read through a separate **read-only** SQLite connection, and every statement is
  additionally checked with SQLite's `stmt.readonly`.
* Local webhook: `127.0.0.1` only, `X-S3X-Secret` compared in constant time, requests with an
  `Origin` header (browsers) refused, JSON only, 64 KB limit. Feed: https only, 1 MB / 15 s limits,
  no redirects, per-event validation.
* CSV export neutralises spreadsheet formulas; attached files are opened by index, never by a path
  coming from the renderer. Discord posts are sent with `allowed_mentions: { parse: [] }`.
* No telemetry, no analytics, no remote code, no auto-update.

## System voice

* `src/main/system/provider.ts` — `ChatProvider { id, name, model, chat({ messages, tools?, signal? }) }`.
  * `MockProvider` (default): deterministic keyword intents → tool calls → log-style answer built only
    from tool results. Used by tests and evals.
  * `OpenAICompatibleProvider`: any `/chat/completions` endpoint with tool calling (LiteLLM,
    OpenRouter, local servers). Base URL + model in Settings → Ассистент, API key in Секреты.
    Plain `http` is accepted only for `localhost`.
* `persona.md` (data folder) is the system prompt, seeded from `resources/persona.default.md`
  (EN + RU: terse `> …` lines, no emojis, «не знаю» when the data is missing, never invents, cites
  `[lead:12]`-style ids, private notes only on explicit request). Editable in Settings → Персона.
* Grounding: facts come only from read-only tools contributed by modules — `find_leads`,
  `outreach_status`, `list_templates`, `get_project`, `list_projects`, `list_tasks_today`,
  `list_tasks`, `list_content`, `search_notes`, `get_note`, `list_signals` — with zod-validated
  arguments. Writes and outbound steps only via `propose_action`.
* Guardrails (`guardrails.ts`): unknown tools / bad arguments are reported back to the model,
  at most 6 calls per step and 3 proposals per question, results cut to a character budget while
  staying valid JSON, emojis stripped, citations of records that no tool returned are flagged in
  the UI. Older messages go through a summarisation hook (`summarize.ts`, extractive stub).
* **Error log**: «Неверно» under an answer stores question, answer and comment in `error_log`;
  an optional rule is appended to the rules section at the end of `persona.md`.

### Evals

`evals/cases.json` lists questions with expected behaviour (tools called, citation types, required
or forbidden text, proposals instead of actions, log style, no emojis, nothing executed or sent).
Each case runs against a fresh in-memory desk with the demo data.

```bash
npm run evals                                   # mock provider (must pass; also part of npm test)
EVAL_PROVIDER=openai-compatible EVAL_BASE_URL=https://openrouter.ai/api/v1 \
  EVAL_MODEL=<model> EVAL_API_KEY=<key> npm run evals -- --persona "%APPDATA%/S3X DESK/persona.md"
npm run evals -- --only followups-today,unknown-fact --json evals-report.json
```

**Run the evals before every change of the persona or the model.** Behind a proxy on Node 24 add
`NODE_USE_ENV_PROXY=1`.

## Notifications and signals

* Toasts (Electron `Notification`, AppUserModelID `com.s3x.desk`) for follow-ups due and the
  outreach queue, project deadlines (N days ahead, on the day, overdue), tasks (morning digest +
  at the due time), content planned today, inbound signals. Each fires once (`notification_log`).
  The scheduler runs in the main process every minute and keeps running with the window closed
  (close to tray). Clicking a toast opens the related screen.
* Inbound feed: Settings → Ленты; the site endpoint returns
  `{ "events": [{ "id", "type", "title", "body?", "url?", "ts" }] }`, polled every N minutes,
  de-duplicated by id.
* Local webhook for scripts on this PC:
  `curl -X POST http://127.0.0.1:47821/signal -H "Content-Type: application/json" -H "X-S3X-Secret: …" -d '{"type":"backup.done","title":"Бэкап готов"}'`
  (one event or `{ "events": [...] }`).
* Discord: Сигналы → Discord queues a post; it goes out only after «Подтвердить».

## Theme

All colors, fonts, sizes, spacing, radii and durations live in `src/renderer/styles/tokens.css`;
other stylesheets only reference variables. Settings → Тема edits the color and size tokens live
(`<input type="color">`), saves overrides to `theme.json` and can reset to `tokens.css`. Fonts
(Inter, JetBrains Mono) are bundled from `@fontsource`. `prefers-reduced-motion` and the
«Без анимаций» switch disable transitions.

## Dependencies

Shipped in the packaged app's `node_modules`:

| package | why |
| --- | --- |
| `better-sqlite3` | synchronous SQLite with FTS5 for the main process; Node-API prebuilds load in Electron without rebuilding |

`.npmrc` sets `ignore-scripts=true`: better-sqlite3's prebuilt binaries are used as they are (npm
would otherwise run a no-op `node-gyp rebuild` that needs Python and Visual Studio Build Tools on
Windows), and no dependency runs install scripts. Electron downloads its binary on the first
`npm run dev` / `npx electron`.

Bundled by Vite into `out/` (kept in `devDependencies` so the installer stays small):

| package | why |
| --- | --- |
| `react`, `react-dom` | UI (React 19) |
| `zustand` | tiny store for navigation and UI state |
| `zod` | runtime validation of every IPC input, settings, secrets, tool arguments and action payloads; JSON Schema for tools |
| `fflate` | zip for full backups, pure JS, no dependencies |
| `@fontsource/inter`, `@fontsource/jetbrains-mono` | fonts served locally, no CDN |

Tooling:

| package | why |
| --- | --- |
| `electron` | runtime |
| `electron-vite`, `vite`, `@vitejs/plugin-react` | one config for main/preload/renderer builds and the HMR dev server |
| `typescript` | strict type checking (`npm run typecheck`) |
| `vitest` | tests for pure logic, services through the real IPC router, evals |
| `electron-builder` | Windows NSIS + portable packages |
| `@types/node`, `@types/react`, `@types/react-dom`, `@types/better-sqlite3` | type definitions |

## Tests

`npm test` — 172 tests in 28 files (the list below is the original set; REVERSE added the graph, vault, force layout, pulses, toast, autonomy/journal, signal log and import tests): migrations and schema versioning, IPC router validation,
settings defaults and deep merge, secret store, ConfirmedAction lifecycle, read-only guard,
follow-up scheduler, daily limits and the Next-lead pick, template rendering and variant rotation,
CSV import/export and encodings, leads workflow end to end, projects timeline and deadline toasts,
quick-add parser and repeating tasks, content calendar and file attachments, FTS search and the
private-note guard, inbound feed parsing, webhook handler (and a real 127.0.0.1 listener), Discord
via confirmation, settings/demo data/backup round trip/data folder move, assistant guardrails,
providers, the assistant loop with scripted and broken providers, and the eval suite.

## Not done / next steps

* The Windows installer was not built or tried here (built and tested on Linux only; the app was
  run under Xvfb). Check `npm run dist:win`, toasts, tray and autostart on Windows 11; toasts and
  autostart need the packaged app.
* Icons are generated placeholders (`resources/icon.png`, `tray.png`); provide a real `.ico` and a
  16 px tray icon.
* No code signing and no auto-update (by choice: nothing is fetched from the internet).
* Assistant: no streaming and no cancel button; the summariser is an extractive stub; the
  OpenAI-compatible provider was tested against a stub server, not a real gateway.
* Discord posting and the feed poller were tested with stubs only; set the secrets and try them.
* Only Russian UI strings; there is no language switch yet (copy `ru.ts` to add one).
* No automated UI/E2E tests (the screens were checked by hand); a Playwright-for-Electron
  smoke test would be the next step.
* Leads: no bulk edit beyond «В очередь», no pagination beyond 5 000 rows, no per-variant reply
  statistics yet. Content calendar has no drag and drop.
* Moving the data folder copies data and leaves the old copy in place; a restored backup keeps the
  previous database as `desk.db.bak-<time>`.

Out of scope by design: automatic sending of messages, scraping, browser automation, bots acting on
third-party platforms, payments, vendor lock-in for the assistant.
