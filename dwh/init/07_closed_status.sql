-- Third period status: 'closed' (draft -> approved -> closed).
-- A closed period cannot be reopened through the application, only directly in the database.
ALTER TABLE planning.plan_period_status DROP CONSTRAINT IF EXISTS plan_period_status_status_check;
ALTER TABLE planning.plan_period_status
    ADD CONSTRAINT plan_period_status_status_check CHECK (status IN ('draft', 'approved', 'closed'));
