-- Cell comments. Each plan record carries the cell's comment as of that save,
-- so the current comment is the one of the cell's latest record (history stays in the journal).
-- A save that changes only the comment adds a record with amount 0.
ALTER TABLE planning.plan         ADD COLUMN IF NOT EXISTS comment text;
ALTER TABLE planning.plan_landing ADD COLUMN IF NOT EXISTS comment text;
