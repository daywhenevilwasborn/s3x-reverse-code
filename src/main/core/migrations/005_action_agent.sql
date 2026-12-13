-- 13.12.2026: the trust ladder (modules/agents/trust.ts). An office agent's proposal remembers its agent: the autopilot
-- gives each agent the autonomy it earned (never above the owner's level), and a rejection or an Undo takes it away.
ALTER TABLE pending_actions ADD COLUMN agent_id INTEGER;
ALTER TABLE decision_journal ADD COLUMN agent_id INTEGER;
