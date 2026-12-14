-- 14.12.2026: a rule gets its own test (Lelouch: «встроил сейчас, раз это полезно»). The case a lesson was born from is
-- frozen when it is born: what the agent was asked, what its tools returned, the pages it read and what it answered. The
-- habitat replays it weekly with the rule and without it (habitat/rule-tests.ts). Rules older than this get the next
-- run of their agent as their case.
CREATE TABLE agent_lesson_cases (
  task_id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  what TEXT NOT NULL DEFAULT '',
  ask TEXT NOT NULL,
  materials TEXT NOT NULL DEFAULT '',
  pages TEXT NOT NULL DEFAULT '[]',
  answer TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX agent_lesson_cases_agent ON agent_lesson_cases (agent_id, created_at);
