-- Status 'submitted' ("На согласовании"): the planner sends a category of a period for approval,
-- the approver approves or rejects it (back to 'draft').
-- draft -> submitted -> approved, submitted -> draft (reject), approved -> draft (reopen).
ALTER TABLE planning.plan_period_status DROP CONSTRAINT IF EXISTS plan_period_status_status_check;
ALTER TABLE planning.plan_period_status
    ADD CONSTRAINT plan_period_status_status_check
    CHECK (status IN ('draft', 'submitted', 'approved', 'closed'));
