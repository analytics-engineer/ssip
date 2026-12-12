-- Approval status of plan periods: a journal, rows are only added.
-- Current status of a period = its latest row (see planning.plan_period_status_current).
-- A period without rows is a draft ("В работе").
CREATE TABLE IF NOT EXISTS planning.plan_period_status (
    id          bigserial   PRIMARY KEY,
    period      date        NOT NULL,
    status      text        NOT NULL CHECK (status IN ('draft', 'approved', 'closed')),
    changed_by  text        NOT NULL,
    changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_period_status_period_idx ON planning.plan_period_status (period, id);
