-- Periods available for planning: periods that already have a plan
-- plus the months of the actuals shifted one year ahead (targets for "copy last year's fact")
CREATE OR REPLACE VIEW planning.plan_period AS
SELECT period FROM planning.plan
UNION
SELECT (period + INTERVAL '1 year')::date FROM planning.fact;
