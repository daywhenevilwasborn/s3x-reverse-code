# agents

The office: agents that take tasks, call tools, write letters and learn from what went wrong.

| Folder | What lives there |
|---|---|
| `./` | Module entry points: `main.ts` (timers, IPC), `contract.ts` (typed calls for the UI), `service.ts` (tasks and agents in the database) with its parts `owner-desk.ts` (decisions, proposals, questions to the owner) and `office-day.ts` (routines, the scout, the away report), `ui.tsx` (the Office screen), plus presence, voice, Twitch and the session bridge. |
| `run/` | How one task runs: `runner.ts` (the model loop), `tools.ts`, `recipes/` (code-first jobs, one file per subject), the dispatcher that picks an engine, `engine-book.ts` (engines, budget, ledger, leash), `runner-engines.ts` (the runner's model calls: readiness, keys, failover), guards against injected text, fact checks, web research, the roster of agents. |
| `mail/` | Letters to leads: the outbox and its checks, reading replies (`inbox.ts`), auto-replies, letter style. |
| `cardinal/` | How the system learns: lessons and precedents, rule trials, quality and evals, drives (what is short), the trust ladder, the chronicle, the map of what to grow. |
| `screens/` | The parts of the Office screen (`ui.tsx` only assembles them): the map, the live feed, agent and task cards, engines, mail, shared helpers in `office-parts.tsx`; and the other tabs: quality, evals, task trace, Llivel's screen. |
| `cathedral/` | The 3D view of the office. |
| `migrations/` | SQL steps of this module's tables, applied in order on start. |
