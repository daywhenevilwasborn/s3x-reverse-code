-- 13.12.2026 (Lelouch: «не строим клетку "я не знаю"» — система, не зная, ищет, проверяет и учится). Вопрос агента к
-- системе: разведчик ищет ответ в интернете, сито проверяет (первоисточник или два сайта), проверенный ответ с
-- источником возвращается агенту в следующие задачи. Правилом ответ становится только по «да» владельца, как и всё.
CREATE TABLE system_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  agent_id INTEGER,
  task_id INTEGER,
  status TEXT NOT NULL DEFAULT 'open',
  tries INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  answer_item_id INTEGER,
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX system_questions_status ON system_questions (status, updated_at);
CREATE INDEX system_questions_agent ON system_questions (agent_id, status);
ALTER TABLE archive_items ADD COLUMN question_id INTEGER;
