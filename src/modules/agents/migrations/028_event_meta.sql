-- The step journal of an agent. Each event can carry the parsed data of its step: which tool, with which arguments,
-- what it returned, how long it took and whether it failed; an engine's answer carries the model, tokens and time.
-- Before, all of this lived only in one truncated text line.
ALTER TABLE agent_events ADD COLUMN meta TEXT;
