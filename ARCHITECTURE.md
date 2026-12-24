# Architecture

How REVERSE is put together, the rules that keep it that way, and how to add a feature. The [README](README.md) has the
picture of the processes; this file is for the person who changes the code. Every rule below names the check that
enforces it, so breaking one fails `npm test`, `npm run lint` or `npm run typecheck`, not a review.

## Layout

```
src/
  main/        the Electron main process: boot, database, IPC router, scheduler, jobs, tray, windows, updater
    core/      the AppContext and what it carries: clock, settings, secrets, action queue, events, health, jobs
    db/        connection (better-sqlite3 or libsql), migrations, small SQL helpers
    ipc/       the router: one invoke channel, zod-validated contracts, the typed client used by tests
    web/       the way to strangers' pages: the public-address rule, guarded fetch, search, page text
    testing/   createTestApp(): the real core and modules over an in-memory database
  preload/     one bridge to the router; no Node APIs reach the renderer
  renderer/    React screens' shell: navigation, shared components, hooks, i18n (ru.ts), stores
  shared/      code both processes use: IPC contract types, schemas, dates, pure helpers
  modules/     the features, one folder each, listed in modules/index.ts
native/s3x-core  the Rust core (number work), compiled to WebAssembly and checked in
evals/         behaviour cases for the assistant, run against a scripted or a real model
```

## A module

A feature is one folder under `src/modules/<id>/`, registered by one line in `src/modules/index.ts`. Both processes
find the halves by file name (`main.ts`, `ui.tsx`), so registering is the only wiring.

| File | What it is | Who may import it |
|---|---|---|
| `contract.ts` | The typed IPC surface: `defineContract(id, { list: query(...), add: mutation(...) })` with zod inputs and the result types. | Anyone: both processes, other modules |
| `api.ts` | What other modules use in the main process: a service accessor, a few helpers. Only what is really used elsewhere. | Main-process code outside the module |
| `ui-api.tsx` | What other screens use: a component, a parser. | Screens outside the module |
| `main.ts` | `export default defineModule({ id, migrations, ipc, actionKinds, tools, reminders, tick, start, ... })`: wiring only. | The registry (by file name) |
| `service.ts` | The logic, as a class taking the slice of the context it needs: `type Deps = Pick<AppContext, 'db' \| 'clock'>`. | Its own module |
| `ui.tsx` | `export default defineUi({ id, title, sigil, Screen, commands })`. | The registry (by file name) |
| `migrations/NNN_name.sql` | Plain SQL, numbered without gaps, applied once in order. | The migration runner |
| `*.test.ts` | Tests next to the code they test. | Nobody |

Big modules keep the same entry files and group the rest in folders (`agents/run`, `agents/mail`, `agents/cardinal`,
see [its README](src/modules/agents/README.md)). When the wiring itself grows long, `main.ts` keeps the definition and the
IPC, and each other member gets a file: `services.ts`, `proposals.ts`, `tools.ts`, `background.ts` (as in `agents`).

**The system's own mechanics are switchable and reversible.** A behaviour that changes records by itself (the pain
ladder, skills, …) is listed in `shared/mechanics.ts` with a switch in `settings.reverse.mechanics` and a journal
prefix. Its changes go through `ctx.actions.systemChange(kind, payload)`: an action kind with an inverse, written to
`decision_journal` like the Eye's own reversible changes, so one entry or all of a mechanic's entries can be undone
(Настройки → «Механики», `actions.undoMechanic`).

**A service with several jobs keeps them as parts.** When a service grows a second job (the leads and their outreach,
and also the leads' addresses), that job becomes a class in its own file which the service builds in its constructor
and holds in a read-only property, sharing the service's deps: `leads.addresses.bounce(...)`, `leads.site.analyzeSite(id)`,
`agents.engineBook.engines()`, `habitat.exam.runExam()`, `runner.engines.chat(...)`. Callers name the part; the
service does not forward to it. A screen does the same with its parts: `ui.tsx` assembles the screen, each tab or
section is a file beside it. Pure code a part needs (constants, row types, text helpers) goes in a file of its own
(`habitat/numbers.ts`, `habitat/records.ts`) so no part imports its service at run time.

**Enforced by** `src/modules/boundaries.test.ts`: every registered module has the three entry files and the id in
`main.ts` matches its folder; migrations are numbered `001, 002, …`; code outside a module imports only its `contract`,
`api` or `ui-api`; a screen never imports an `api.ts` (main-process code) and the main process never imports a
`ui-api.tsx`; a public face only re-exports its own module. Tests may look inside what they test.

## Lifecycle

```
boot (app and tests)            runtime (the app only)              every minute (the scheduler)
-------------------             ----------------------              ----------------------------
migrations, in registry order   start(ctx): connect the outside     reminders(ctx, now) -> toasts
actionKinds -> action queue       world and start background jobs   tick(ctx, now)      -> time-based work
init(ctx): seed, recover        stop(): on quit
ipc(ctx) -> router
```

* `boot()` (`src/main/core/bootstrap.ts`) builds one `AppContext` and runs the first column for every module. The test
  harness calls the same `boot()` with a `ManualClock`, an HTTP stub and a stub platform.
* `start()` is the only door to the outside world: real mail servers, child processes, the microphone, timers. The
  tests never call it, so a test is offline by construction. Before `start()` a module works with its offline
  defaults (an address check answers «unknown», `npm audit` finds nothing).
* Recurring work goes through `backgroundJobs.every({ id, label, firstMs, everyMs, run })` (`src/main/core/jobs.ts`):
  a job never overlaps itself, its time goes to the profiler, and `reverse_health` lists it. A module keeps its own
  timer only for a watchdog that lives and dies with one connection.

## Rules

**Side effects go through the context.** The database (`ctx.db`, and `ctx.readDb` for anything a model may ask),
time (`ctx.clock.now()`, and `ctx.clock.wait(ms)` for every pause: between requests, before a retry, in a queue), the
network (`ctx.http`), the OS (`ctx.platform`), toasts (`ctx.notifier`), secrets (`ctx.secrets`). That is what lets the
harness replace them, and why there is no `process.env.VITEST` in the product code.

**An outbound action waits for a click.** An action that sends data outside the computer is an `ActionKind` with
`outbound: true`. It is stored as a proposal and runs only from the confirm handler. Only internal, reversible steps
may run on their own, each with an undo, within the autonomy level the owner set. Letters have their own queue
(`agents/mail/outbox.ts`): held for the owner until their writer has earned trust, and always when a check has a remark.

**An address an agent chose is opened in one way.** `openPublic` (`src/main/web/`) for a page read by code,
`strangerWindow` for a page that must be seen. The body of a stranger's page is read with `readCapped`, never with
`res.text()`: it stops at a limit; and it is taken apart inside `withinTime`, because a page can keep a regular
expression busy for ever. The reasons are in [SECURITY.md](SECURITY.md).

**Imports go one way.** What two modules need sits below both, in `src/shared` or `src/main`. **Enforced by**
`boundaries.test.ts` (no loop through any chain of files) and oxlint's `import/no-cycle`.

**Modules stay independent in the database.** No foreign keys between modules' tables: a reference to another
module's row is a soft one (`tasks.project_id`), and the reader checks the other table exists (`hasTable`), so tasks
work with the projects module switched off. The tests prove it (`tasks.test.ts`: «works without the projects module»).

**Screens read through the contract and refresh by namespace.** `const tasks = api(tasksContract)`, then
`useQuery(() => tasks.list({ view }), [view], ['tasks', 'projects'])`: every mutation of a namespace emits
`data:changed`, and the queries listening to it reload.

**Screens derive, they do not copy.** No effect that only copies props or query data into state: a draft sits on top
of the stored value (`const value = edited ?? stored`), a value that must restart when its source changes is adjusted
while rendering (`useChanged`, `useArrival` for navigation params), time is state (`useNow`, `useRecent`), loops and
listeners read the latest value through `useLatest` or `useEffectEvent`. **Enforced by** oxlint: the React rules
(`exhaustive-deps`, `set-state-in-effect`, `refs`, `purity`, `immutability`) are errors, and a rule may be switched off
on one line only with the reason written after `--`.

**Words.** Code and comments are in English; everything the owner reads in the app (screens, toasts, the descriptions of
proposed actions) comes from `src/renderer/i18n/ru.ts`. Test data is made up.

## Adding a module

A small bookmarks list, end to end.

1. **Contract** `src/modules/bookmarks/contract.ts`

   ```ts
   import { z } from 'zod';
   import { defineContract, mutation, NoInput, query } from '@shared/ipc';
   import { zId, zTitle } from '@shared/schemas';

   export interface Bookmark { id: number; title: string; url: string; createdAt: string }

   export const bookmarksContract = defineContract('bookmarks', {
     list: query(NoInput).returns<Bookmark[]>(),
     add: mutation(z.object({ title: zTitle, url: z.url() })).returns<Bookmark>(),
     remove: mutation(z.object({ id: zId })).returns<void>(),
   });
   ```

2. **Migration** `migrations/001_bookmarks.sql`

   ```sql
   CREATE TABLE bookmarks (
     id         INTEGER PRIMARY KEY,
     title      TEXT NOT NULL,
     url        TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   ```

3. **Service** `service.ts`: a class over `Pick<AppContext, 'db' | 'clock'>`, rows mapped to the contract's types
   (`created_at` → `createdAt`), times from `nowIso(this.deps.clock)`.

4. **Wiring** `main.ts`

   ```ts
   const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));
   export const bookmarksService = perContext((ctx: AppContext) => new BookmarksService(ctx));

   export default defineModule({
     id: 'bookmarks',
     migrations,
     ipc: (ctx) => {
       const svc = bookmarksService(ctx);
       return [implement(bookmarksContract, { list: () => svc.list(), add: (input) => svc.add(input), remove: ({ id }) => svc.remove(id) })];
     },
   });
   ```

5. **Screen** `ui.tsx`

   ```tsx
   const bookmarks = api(bookmarksContract);

   function BookmarksScreen() {
     const list = useQuery(() => bookmarks.list(), [], ['bookmarks']);
     // ... ScreenHeader, the list, a form that calls bookmarks.add(...)
   }

   export default defineUi({ id: 'bookmarks', title: ru.nav.bookmarks, sigil: 'ring', Screen: BookmarksScreen });
   ```

6. **Register** `'bookmarks'` in `src/modules/index.ts` (the place in the list is the place in the navigation) and add
   `nav.bookmarks` to `ru.ts`.

7. **Test** `bookmarks.test.ts`, through the real router and a real database, on both engines:

   ```ts
   const app = createTestApp({ modules: ['bookmarks'] });
   const client = app.client(bookmarksContract);
   await client.add({ title: 'Docs', url: 'https://example.com/docs' });
   expect(await client.list()).toMatchObject([{ title: 'Docs' }]);
   ```

If another module needs bookmarks later, export the accessor from `bookmarks/api.ts` and import it from there.

## Checks

| Command | What it guards |
|---|---|
| `npm run typecheck` | Strict TypeScript for both processes, `noUncheckedIndexedAccess` included. |
| `npm run lint` | oxlint: the React rules, no `any`, no import cycles, no `eval`, all as errors. |
| `npm test` and `DESK_DB_DRIVER=libsql npm test` | Every test on both database engines: module boundaries and shape, source hygiene (no control characters, no `\b` next to Cyrillic, the type checker switched off nowhere, no hand-made sleep on the main side), the modules through the router. |
| `npm run build && npm run smoke:main` | The main bundle builds and evaluates in Electron (an import cycle in the wrong order fails here). |
| `npm run ui:check` | Every screen at two sizes against a running `preview:web`: nothing covered, nothing clipped, no console errors. |
