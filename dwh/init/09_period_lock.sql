-- Opening / closing periods for input, per category (like data locking by version and period
-- in SAC or work status by category and time in BPC). Independent of the approval status:
-- input is allowed when the period is open for the category and the category is in work.
-- A journal, rows are only added; a period without rows is closed.
CREATE TABLE IF NOT EXISTS planning.plan_period_lock (
    id          bigserial   PRIMARY KEY,
    period      date        NOT NULL,
    category    text        NOT NULL CHECK (category IN ('plan', 'adjustment')),
    is_open     boolean     NOT NULL,
    changed_by  text        NOT NULL,
    changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_period_lock_period_idx
    ON planning.plan_period_lock (period, category, id);

-- Current state per (period, category): the latest row (by time; id breaks ties)
CREATE OR REPLACE VIEW planning.plan_period_lock_current AS
SELECT DISTINCT ON (period, category) period, category, is_open, changed_by, changed_at
FROM planning.plan_period_lock
ORDER BY period, category, changed_at DESC, id DESC;
