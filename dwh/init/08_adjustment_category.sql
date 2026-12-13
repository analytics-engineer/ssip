-- Category (version) of plan data: 'plan' ("План") and 'adjustment' ("Корректировка").
--   planning.plan, planning.plan_landing   get the characteristic category (existing rows: 'plan')
--   planning.plan_period_status            statuses are kept per (period, category)
-- Workflow: an adjustment can be entered only while the period's plan is approved or closed,
-- so at most one category of a period is open for input. The cell comment is shared:
-- it is the comment of the cell's latest record over both categories.
-- Non-destructive, safe to run more than once.

ALTER TABLE planning.plan ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'plan';
ALTER TABLE planning.plan DROP CONSTRAINT IF EXISTS plan_category_check;
ALTER TABLE planning.plan
    ADD CONSTRAINT plan_category_check CHECK (category IN ('plan', 'adjustment'));

-- The landing table only holds rows of a save in progress: its key gets the category
ALTER TABLE planning.plan_landing ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'plan';
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = 'planning.plan_landing'::regclass AND i.indisprimary
          AND a.attname = 'category'
    ) THEN
        ALTER TABLE planning.plan_landing DROP CONSTRAINT plan_landing_pkey;
        ALTER TABLE planning.plan_landing
            ADD PRIMARY KEY (request_id, period, department, cost_item, category);
    END IF;
END $$;

ALTER TABLE planning.plan_period_status ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'plan';
ALTER TABLE planning.plan_period_status DROP CONSTRAINT IF EXISTS plan_period_status_category_check;
ALTER TABLE planning.plan_period_status
    ADD CONSTRAINT plan_period_status_category_check CHECK (category IN ('plan', 'adjustment'));
CREATE INDEX IF NOT EXISTS plan_period_status_period_category_idx
    ON planning.plan_period_status (period, category, id);

-- Current status per (period, category); category is the last column (CREATE OR REPLACE
-- can only append columns)
CREATE OR REPLACE VIEW planning.plan_period_status_current AS
SELECT DISTINCT ON (period, category) period, status, changed_by, changed_at, category
FROM planning.plan_period_status
ORDER BY period, category, changed_at DESC, id DESC;
