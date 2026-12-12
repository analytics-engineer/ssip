-- Actuals and a plan/fact comparison
--   planning.fact       actual values per cell (loaded data, one row per cell)
--   planning.plan_fact  plan (sum of deltas) vs fact per cell, with the deviation

CREATE TABLE IF NOT EXISTS planning.fact (
    period      date           NOT NULL,          -- first day of the month
    department  text           NOT NULL,
    cost_item   text           NOT NULL,
    amount      numeric(14, 2) NOT NULL,
    source      text           NOT NULL,
    loaded_at   timestamptz    NOT NULL DEFAULT now(),
    PRIMARY KEY (period, department, cost_item)
);

-- Demo: actuals for 01-02.2026 (source for copying "fact of last year" into 01-02.2027) and 12.2026
INSERT INTO planning.fact (period, department, cost_item, amount, source) VALUES
    ('2026-01-01', 'Продажи',   'ФОТ',       1105300.00, 'demo'),
    ('2026-01-01', 'Продажи',   'Маркетинг',  312750.50, 'demo'),
    ('2026-01-01', 'ИТ',        'ФОТ',        846000.00, 'demo'),
    ('2026-01-01', 'ИТ',        'Лицензии',   171200.00, 'demo'),
    ('2026-01-01', 'Логистика', 'Транспорт',  398640.20, 'demo'),
    ('2026-02-01', 'Продажи',   'ФОТ',       1110800.00, 'demo'),
    ('2026-02-01', 'Продажи',   'Маркетинг',  365400.00, 'demo'),
    ('2026-02-01', 'ИТ',        'ФОТ',        846000.00, 'demo'),
    ('2026-02-01', 'ИТ',        'Лицензии',    54300.00, 'demo'),
    ('2026-02-01', 'Логистика', 'Транспорт',  431900.75, 'demo'),
    ('2026-12-01', 'Продажи',   'ФОТ',       1172500.40, 'demo'),
    ('2026-12-01', 'Продажи',   'Маркетинг',  287300.00, 'demo'),
    ('2026-12-01', 'ИТ',        'ФОТ',        880000.00, 'demo'),
    ('2026-12-01', 'ИТ',        'Лицензии',   163450.75, 'demo'),
    ('2026-12-01', 'Логистика', 'Транспорт',  415820.30, 'demo')
ON CONFLICT (period, department, cost_item) DO NOTHING;

-- Demo: plan for 12.2026 (initial load, only if the period has no plan yet)
INSERT INTO planning.plan (period, department, cost_item, amount, request_id, changed_by)
SELECT v.period::date, v.department, v.cost_item, v.amount, '00000000-0000-0000-0000-000000000002', 'initial_load'
FROM (VALUES
    ('2026-12-01', 'Продажи',   'ФОТ',       1150000),
    ('2026-12-01', 'Продажи',   'Маркетинг',  300000),
    ('2026-12-01', 'ИТ',        'ФОТ',        880000),
    ('2026-12-01', 'ИТ',        'Лицензии',   150000),
    ('2026-12-01', 'Логистика', 'Транспорт',  400000)
) AS v (period, department, cost_item, amount)
WHERE NOT EXISTS (SELECT 1 FROM planning.plan WHERE period = '2026-12-01');

CREATE OR REPLACE VIEW planning.plan_fact AS
WITH plan AS (
    SELECT period, department, cost_item, SUM(amount) AS amount
    FROM planning.plan
    GROUP BY period, department, cost_item
)
SELECT COALESCE(p.period, f.period)          AS period,
       COALESCE(p.department, f.department)  AS department,
       COALESCE(p.cost_item, f.cost_item)    AS cost_item,
       COALESCE(p.amount, 0)                 AS plan_amount,
       COALESCE(f.amount, 0)                 AS fact_amount,
       COALESCE(f.amount, 0) - COALESCE(p.amount, 0) AS deviation,
       CASE WHEN COALESCE(p.amount, 0) <> 0
            THEN round(COALESCE(f.amount, 0) / p.amount * 100, 1)
       END                                   AS fact_pct
FROM plan p
FULL JOIN planning.fact f USING (period, department, cost_item);

-- Demo: actuals for 03-11.2026, generated around a base value per cell
-- (seasonal swing + deterministic noise; existing rows are kept)
INSERT INTO planning.fact (period, department, cost_item, amount, source)
SELECT m.period::date, b.department, b.cost_item,
       round((b.base
              * (1 + 0.04 * sin(extract(month FROM m.period)::float / 12 * 2 * pi()))
              * (1 + (abs(hashtext(m.period::text || b.department || b.cost_item)) % 700 - 350) / 10000.0)
             )::numeric, 2),
       'demo'
FROM generate_series('2026-03-01'::date, '2026-11-01'::date, interval '1 month') AS m (period)
CROSS JOIN (VALUES
    ('Продажи',   'ФОТ',       1140000),
    ('Продажи',   'Маркетинг',  330000),
    ('ИТ',        'ФОТ',        860000),
    ('ИТ',        'Лицензии',   120000),
    ('Логистика', 'Транспорт',  410000)
) AS b (department, cost_item, base)
ON CONFLICT (period, department, cost_item) DO NOTHING;
