-- Turns the old one-row-per-period status table into the journal (existing rows become its
-- first entries) and creates the view of current statuses. Safe to run more than once.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'planning' AND table_name = 'plan_period_status' AND column_name = 'id'
    ) THEN
        ALTER TABLE planning.plan_period_status DROP CONSTRAINT plan_period_status_pkey;
        ALTER TABLE planning.plan_period_status ADD COLUMN id bigserial PRIMARY KEY;
        CREATE INDEX IF NOT EXISTS plan_period_status_period_idx
            ON planning.plan_period_status (period, id);
    END IF;
END $$;

-- Current status per period: the latest row (by time; id breaks ties within one transaction)
CREATE OR REPLACE VIEW planning.plan_period_status_current AS
SELECT DISTINCT ON (period) period, status, changed_by, changed_at
FROM planning.plan_period_status
ORDER BY period, changed_at DESC, id DESC;
