-- Planning (SAP DSO-style, additive delta records)
--   planning.plan          one table: characteristics + amount (a delta) + who/when/request.
--                          Current value of a cell = SUM(amount) over its characteristics.
--   planning.plan_landing  new values entered by users; the delta against planning.plan
--                          is computed in SQL, written to planning.plan, landing rows removed.
CREATE SCHEMA IF NOT EXISTS planning;

CREATE TABLE IF NOT EXISTS planning.plan (
    id          bigserial      PRIMARY KEY,
    period      date           NOT NULL,          -- first day of the month
    department  text           NOT NULL,
    cost_item   text           NOT NULL,
    amount      numeric(14, 2) NOT NULL,          -- delta of this record
    request_id  uuid           NOT NULL,          -- one per save
    changed_by  text           NOT NULL,
    changed_at  timestamptz    NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_cell_idx ON planning.plan (period, department, cost_item);
CREATE INDEX IF NOT EXISTS plan_request_idx ON planning.plan (request_id);

CREATE TABLE IF NOT EXISTS planning.plan_landing (
    request_id  uuid           NOT NULL,
    period      date           NOT NULL,
    department  text           NOT NULL,
    cost_item   text           NOT NULL,
    amount      numeric(14, 2) NOT NULL,          -- new (full) value entered by the user
    loaded_at   timestamptz    NOT NULL DEFAULT now(),
    PRIMARY KEY (request_id, period, department, cost_item)
);

-- Demo data: initial load (only on an empty table)
INSERT INTO planning.plan (period, department, cost_item, amount, request_id, changed_by)
SELECT v.period::date, v.department, v.cost_item, v.amount, '00000000-0000-0000-0000-000000000001', 'initial_load'
FROM (VALUES
    ('2027-01-01', 'Продажи',   'ФОТ',        1200000),
    ('2027-01-01', 'Продажи',   'Маркетинг',   350000),
    ('2027-01-01', 'ИТ',        'ФОТ',         900000),
    ('2027-01-01', 'ИТ',        'Лицензии',    180000),
    ('2027-01-01', 'Логистика', 'Транспорт',   420000),
    ('2027-02-01', 'Продажи',   'ФОТ',        1200000),
    ('2027-02-01', 'Продажи',   'Маркетинг',   400000),
    ('2027-02-01', 'ИТ',        'ФОТ',         900000),
    ('2027-02-01', 'ИТ',        'Лицензии',     60000),
    ('2027-02-01', 'Логистика', 'Транспорт',   450000)
) AS v (period, department, cost_item, amount)
WHERE NOT EXISTS (SELECT 1 FROM planning.plan);
