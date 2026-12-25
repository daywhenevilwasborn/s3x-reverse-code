# S3X REVERSE

[![ci](https://github.com/daywhenevilwasborn/s3x-reverse-code/actions/workflows/ci.yml/badge.svg)](https://github.com/daywhenevilwasborn/s3x-reverse-code/actions/workflows/ci.yml)

> **For viewing only.** © 2026 Lelouch, S3X, [all rights reserved](LICENSE). You are welcome to read the code; please do not
> copy it, reuse it or publish it elsewhere. The name, the signs and the logos of S3X are not free to use either.

A Windows desktop workspace for a one-person web studio: leads and outreach, offers and orders, projects,
tasks, notes, and an office of AI agents that research, draft and check work. People approve: the agents propose,
and nothing leaves the computer without a click.

Electron 44 · React 19 · TypeScript 7 (strict) · SQLite on two engines · a Rust core compiled to WebAssembly.
The interface speaks English, Polish and Russian; code, comments and docs are in English.

![The agents' office](docs/screens/office.jpg)

| Habitat: the system's own state | Pulse: the world around the market |
| --- | --- |
| ![habitat](docs/screens/habitat.jpg) | ![pulse](docs/screens/pulse.jpg) |
| **Leads** | **Memory: notes as a graph** |
| ![leads](docs/screens/leads.jpg) | ![memory](docs/screens/memory.jpg) |

*Screenshots use made-up demo data (Settings → Data → “Load demo data”).*

## In numbers

| | |
| --- | --- |
| TypeScript / TSX | ~122 000 lines, 27 feature modules |
| Tests | 1 429 tests in 222 files, run on **both** database engines in CI |
| Rust core | backtests and a lead value model, compiled to WebAssembly, with parity tests against the TypeScript originals |
| SQL | per-module migrations, versioned, applied on start |
| Lint | oxlint, zero errors, part of CI |
| History | 720+ commits since October 2026 in a private repository; this public copy keeps that history as milestones |

## How it is made

One developer, working with an AI pair programmer. I decide what the app should do, design each feature, set the rules
the code keeps (module boundaries, no real network in tests, every outbound action behind a click) and review every
change; the code itself is written together with [Claude Code](https://claude.com/claude-code), which is why commits
carry its `Co-Authored-By` line. The test suite on two database engines, the lint gate and CI are what keep that
honest.

The app is used every day on real work. In this public copy the names, sites and addresses of real businesses that
appear in tests are replaced with made-up ones, and working notes and internal documents are left out; the code is
otherwise the same as in the private repository.

## Architecture

```mermaid
flowchart LR
  subgraph R["Renderer · sandbox, contextIsolation, strict CSP"]
    UI["Screens<br/>src/modules/*/ui.tsx"] --> Client["typed IPC client"]
  end

  Client -- "one invoke channel" --> P["preload<br/>no Node APIs"]
  P --> Router

  subgraph M["Main process"]
    Router["IPC router<br/>zod-validated contracts"] --> Svc["Module services<br/>src/modules/*/main.ts"]
    Svc --> DB[("SQLite<br/>better-sqlite3 or libsql")]
    Svc --> Core["Rust core<br/>WebAssembly"]
    Jobs["Background jobs<br/>health, stall alarms, one hold switch"] --> Svc
    Svc -- "anything outbound" --> Q["Confirmation queue<br/>runs only on a click"]
    subgraph O["Agents' office"]
      Disp["Dispatcher<br/>picks an engine, daily budgets"] --> Run["Runner<br/>model loop, tools"]
      Run --> Guards["Guards<br/>injected text, fact checks, letter checks"]
      Learn["Learning<br/>lessons, precedents, evals, trust ladder"]
    end
    Svc --> Disp
    Run -- "read-only tools" --> DB
    Run -- "propose" --> Q
  end

  Run -- "letters" --> Box["Outbox<br/>held until released or the writer is trusted"]
  Q --> Out["Sites, chats"]
  Box --> Mail["Mail"]
```

The rules that keep this shape, the lifecycle of a module and a walk-through of adding one are in
[ARCHITECTURE.md](ARCHITECTURE.md).

* **Modules.** Every feature is one folder under `src/modules/<id>/`: `contract.ts` (typed IPC with zod schemas,
  shared by both halves), `migrations/*.sql`, `service.ts`, `main.ts` (wiring), `ui.tsx` (the screen) and tests.
  `src/modules/index.ts` lists the modules, one line each; adding a module touches nothing else.
* **Main process** (`src/main`) owns every side effect: database, files, network, notifications, tray, secrets.
  `core/bootstrap.ts` runs the migrations and wires the services into one `AppContext`.
* **Two database engines.** `better-sqlite3` locally, or `libsql` for a shared team database (a local replica of a
  remote primary). Both expose the same API; `DESK_DB_DRIVER=libsql` switches engines and CI runs every test on both.
* **Rust core** (`native/s3x-core`, no dependencies, plain C ABI). The heavy number work runs here; the TypeScript
  versions stay as the reference, and parity tests prove both give the same numbers.
* **Agents' office** (`src/modules/agents`). A dispatcher chooses an engine per task (local CLI or an
  OpenAI-compatible API, each with its own daily budget). The runner loops over tools. Guards flag instructions
  hidden in fetched pages, check facts and review every letter. Agents learn from approved lessons, earlier decisions
  on similar cases, and a trust ladder per agent and action. See [the module's README](src/modules/agents/README.md).

## Safety by design

* **Changes are proposals.** What an assistant wants to post or change is a typed action with a zod payload, stored as
  pending and run only by the `actions.confirm` handler behind a click.
* **Letters are held until trust is earned.** A writer agent sends without a look only at a high trust level and with at
  most one rejection in its last 20 reviewed letters; any remark from the checks holds the letter for the owner.
* **Autonomy levels.** The assistant may do alone only internal, reversible steps (a task, a note, a status), each
  logged with Undo; the level is a setting.
* **Read-only tools.** Model tools read through a separate read-only connection; with better-sqlite3 every statement
  is also checked with SQLite's own `sqlite3_stmt_readonly`.
* **One hold switch.** «Тишина» pauses everything that acts or spends.
* **Electron hardening.** Sandboxed renderer, context isolation, strict CSP, one IPC channel with sender checks;
  permission requests are denied except the microphone (and the camera only when enabled); navigation away from the
  app is blocked; external links open in the default browser after a scheme check.
* **Secrets** are encrypted with Electron `safeStorage` (DPAPI), never stored in the database, never logged, never
  sent to the renderer.
* **Pages an agent opens** go through a guard that refuses private addresses at the moment of the connection and stops at
  a size limit.

The threat model, the mapping to the Electron checklist and the OWASP list for agents, and the known limits are in
[SECURITY.md](SECURITY.md).

## Quick start

Requirements: Windows 11 and Node 24 (Linux works for development and tests).

```bash
npm install          # prebuilt SQLite binaries; no compiler, Python or Build Tools (see .npmrc)
npm run dev          # Electron + Vite with hot reload
npm run preview:web  # the interface in a browser over the real modules, with demo data
npm run typecheck    # tsgo for main/preload/shared and for the renderer
npm run lint         # oxlint
npm test             # vitest
DESK_DB_DRIVER=libsql npm test   # the same tests on the second engine
npm run build        # typecheck + bundle into out/
```

The Rust core is checked in as WebAssembly (`src/main/native/s3x-core.wasm.ts`); `npm run core:build` rebuilds it and needs
Rust with the `wasm32-unknown-unknown` target.

## Tests

Logic is tested in isolation, and modules are tested end to end through the real IPC router and a real SQLite
database (`src/main/testing/harness.ts`). Every test runs on both database engines. Model calls use a scripted
provider, so the suite needs no network or keys. `evals/` holds behaviour cases for the assistant (tools called,
citations, proposals instead of actions), which run against any OpenAI-compatible provider.

## Licence

© 2026 Lelouch, S3X. All rights reserved. The code, the shaders and the pictures are published for viewing only; the names
S3X and S3X REVERSE, the icon, the signs and the logos belong to S3X. The full text is in [LICENSE](LICENSE). To use any
part of it, ask first. Packages, pictures, maps and fonts made by others are credited in [NOTICE.md](NOTICE.md) and keep
their own terms.
