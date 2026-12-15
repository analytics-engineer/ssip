-- Comments on data cells and rows, as data point comments in SAC: a thread per target, only
-- additions. category 'plan' / 'adjustment' = comment on the value of that category,
-- NULL = comment on the whole row (period, department, cost_item).
-- Separate from planning.plan.comment ("Примечание"), which stays as is.
CREATE TABLE IF NOT EXISTS planning.plan_comment (
    id          bigserial   PRIMARY KEY,
    period      date        NOT NULL,
    department  text        NOT NULL,
    cost_item   text        NOT NULL,
    category    text        CHECK (category IN ('plan', 'adjustment')),
    text        text        NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
    created_by  text        NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS plan_comment_cell_idx
    ON planning.plan_comment (period, department, cost_item);
