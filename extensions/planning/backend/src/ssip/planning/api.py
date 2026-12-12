"""REST API of the extension: served under /extensions/ssip/planning/."""
import math
import uuid
from datetime import date
from decimal import Decimal

import sqlalchemy as sa
from flask import g, request, Response
from flask_appbuilder.api import expose, permission_name, protect, safe
from superset_core.rest_api.api import RestApi
from superset_core.rest_api.decorators import api

from .db import get_engine

# Shared by the API and the page: users need "can read on SsipPlanning".
PERMISSION_VIEW = "SsipPlanning"


@api(
    id="planning_api",
    name="Planning API",
    description="Planning data from the DWH",
)
class PlanningAPI(RestApi):
    openapi_spec_tag = "Planning"
    class_permission_name = PERMISSION_VIEW
    # Flask-AppBuilder exempts APIs from CSRF by default; browser POSTs must send X-CSRFToken
    csrf_exempt = False

    @expose("/plan", methods=("GET",))
    @protect()
    @safe
    @permission_name("read")
    def get_plan(self) -> Response:
        """Current plan values: SUM(amount) per cell
        ---
        get:
          description: >-
            One row per (period, department, cost_item) with the sum of its delta records.
            Optional repeatable query parameter period=YYYY-MM-DD limits the rows to
            these periods (none = all periods).
          responses:
            200:
              description: Plan rows
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        try:
            periods = sorted({date.fromisoformat(p) for p in request.args.getlist("period") if p})
        except ValueError:
            return self.response_400(
                message=f"Некорректный период: {request.args.getlist('period')}"
            )
        with get_engine().connect() as conn:
            rows = [_row(r) for r in conn.execute(SELECT_CURRENT, {"periods": periods})]
        return self.response(200, result=rows)

    @expose("/periods", methods=("GET",))
    @protect()
    @safe
    @permission_name("read")
    def get_periods(self) -> Response:
        """Plan periods with their approval status
        ---
        get:
          description: >-
            Periods of planning.plan_period (plan periods and the actuals
            months one year ahead), for the period filter
          responses:
            200:
              description: Periods
            401:
              $ref: '#/components/responses/401'
        """
        with get_engine().connect() as conn:
            periods = [
                {"period": r.period.isoformat(), "status": r.status}
                for r in conn.execute(SELECT_PERIODS)
            ]
        return self.response(200, result=periods)

    @expose("/approve", methods=("POST",))
    @protect()
    @safe
    @permission_name("approve")
    def approve(self) -> Response:
        """Approve plan periods: they become read-only
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...]}. Sets status 'approved' in
            planning.plan_period_status. Returns the approved periods.
          responses:
            200:
              description: Approved periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        periods = (request.get_json(silent=True) or {}).get("periods")
        if not isinstance(periods, list) or not periods:
            return self.response_400(message="Ожидается непустой список periods")
        try:
            parsed = sorted({date.fromisoformat(p) for p in periods})
        except (TypeError, ValueError):
            return self.response_400(message=f"Некорректные периоды: {periods}")

        params = {"periods": parsed, "changed_by": _username()}
        with get_engine().begin() as conn:
            conn.execute(LOCK_PLAN)  # no save can slip in while periods are being approved
            unknown = conn.execute(SELECT_UNKNOWN_PERIODS, params).scalars().all()
            if unknown:
                return self.response_400(
                    message=f"Нет данных плана за периоды: {_periods_text(unknown)}"
                )
            approved = conn.execute(UPSERT_APPROVED, params).scalars().all()
        return self.response(200, result=[p.isoformat() for p in sorted(approved)])

    @expose("/plan", methods=("POST",))
    @protect()
    @safe
    @permission_name("write")
    def save_plan(self) -> Response:
        """Save new values; the delta is computed in SQL and appended to planning.plan
        ---
        post:
          description: >-
            Body: {"changes": [{"period": "2027-01-01", "department": "...",
            "cost_item": "...", "amount": 150.0, "comment": "..."}, ...]} with the
            new values of the cells; "comment" is the cell's full comment
            (null or empty = no comment). They go to planning.plan_landing; one SQL
            statement writes delta = new - current into planning.plan (a record is
            added when the amount or the comment changed). Returns the request id,
            the number of records and the current values of the cells.
          responses:
            200:
              description: Request id and current rows
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        changes = (request.get_json(silent=True) or {}).get("changes")
        if not isinstance(changes, list) or not changes:
            return self.response_400(message="Ожидается непустой список changes")

        request_id = str(uuid.uuid4())
        landing = []
        for change in changes:
            cell = _cell(change)
            if cell is None:
                return self.response_400(message=f"Некорректное изменение: {change}")
            landing.append({**cell, "request_id": request_id})

        params = {"request_id": request_id, "changed_by": _username()}
        try:
            with get_engine().begin() as conn:  # one transaction: all or nothing
                deltas, rows = _apply_landing(
                    conn, params, lambda: conn.execute(INSERT_LANDING, landing)
                )
        except sa.exc.IntegrityError:
            return self.response_400(message="Ячейка указана в запросе несколько раз")
        except _PeriodApproved as ex:
            return self.response_400(message=_approved_message(ex))
        return self.response(200, request_id=request_id, deltas=deltas, result=rows)

    @expose("/close", methods=("POST",))
    @protect()
    @safe
    @permission_name("close")
    def close(self) -> Response:
        """Close approved periods (final: the application cannot reopen them)
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...]}. Approved periods among them get
            status 'closed'; others are ignored. Returns the closed periods.
          responses:
            200:
              description: Closed periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        periods = (request.get_json(silent=True) or {}).get("periods")
        if not isinstance(periods, list) or not periods:
            return self.response_400(message="Ожидается непустой список periods")
        try:
            parsed = sorted({date.fromisoformat(p) for p in periods})
        except (TypeError, ValueError):
            return self.response_400(message=f"Некорректные периоды: {periods}")

        params = {"periods": parsed, "changed_by": _username()}
        with get_engine().begin() as conn:
            conn.execute(LOCK_PLAN)
            closed = conn.execute(INSERT_CLOSED, params).scalars().all()
        if not closed:
            return self.response_400(message="Закрыть можно только согласованные периоды")
        return self.response(200, result=[p.isoformat() for p in sorted(closed)])

    @expose("/reopen", methods=("POST",))
    @protect()
    @safe
    @permission_name("approve")
    def reopen(self) -> Response:
        """Return approved periods to work (status 'draft')
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...]}. Approved periods among them get
            status 'draft' again; others are ignored. Returns the reopened periods.
          responses:
            200:
              description: Reopened periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        periods = (request.get_json(silent=True) or {}).get("periods")
        if not isinstance(periods, list) or not periods:
            return self.response_400(message="Ожидается непустой список periods")
        try:
            parsed = sorted({date.fromisoformat(p) for p in periods})
        except (TypeError, ValueError):
            return self.response_400(message=f"Некорректные периоды: {periods}")

        params = {"periods": parsed, "changed_by": _username()}
        with get_engine().begin() as conn:
            conn.execute(LOCK_PLAN)
            reopened = conn.execute(UPDATE_REOPEN, params).scalars().all()
        if not reopened:
            return self.response_400(message="Среди выбранных периодов нет согласованных")
        return self.response(200, result=[p.isoformat() for p in sorted(reopened)])

    @expose("/fact-last-year", methods=("GET",))
    @protect()
    @safe
    @permission_name("read")
    def get_fact_last_year(self) -> Response:
        """Actuals of the same months one year earlier, as values for the target periods
        ---
        get:
          description: >-
            Repeatable query parameter period=YYYY-MM-DD (target plan periods).
            Returns the planning.fact cells of period - 1 year with the period set to
            the target one. Nothing is written: the page puts them into the cells
            and the user saves them like manual input.
          responses:
            200:
              description: Cells with the last year's actuals
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        try:
            periods = sorted({date.fromisoformat(p) for p in request.args.getlist("period") if p})
        except ValueError:
            return self.response_400(
                message=f"Некорректный период: {request.args.getlist('period')}"
            )
        if not periods:
            return self.response_400(message="Не указаны периоды")
        with get_engine().connect() as conn:
            cells = [
                {
                    "period": r.period.isoformat(),
                    "department": r.department,
                    "cost_item": r.cost_item,
                    "amount": float(r.amount),
                }
                for r in conn.execute(SELECT_FACT_LAST_YEAR, {"periods": periods})
            ]
        return self.response(200, result=cells)


class _PeriodApproved(Exception):
    pass


def _apply_landing(conn, params: dict, fill_landing) -> tuple[int, list[dict]]:
    """Shared save path: landing -> deltas in planning.plan, inside the caller's transaction.

    fill_landing() puts the new cell values into planning.plan_landing for params["request_id"].
    Returns the number of records written and the current values of the cells.
    """
    # Saves run one at a time, so each delta is computed from committed values
    conn.execute(LOCK_PLAN)
    fill_landing()
    approved = conn.execute(SELECT_APPROVED_IN_REQUEST, params).scalars().all()
    if approved:
        raise _PeriodApproved(approved)
    deltas = conn.execute(INSERT_DELTAS, params).rowcount
    rows = [_row(r) for r in conn.execute(SELECT_CURRENT_FOR_REQUEST, params)]
    conn.execute(DELETE_LANDING, params)
    return deltas, rows


def _approved_message(ex: "_PeriodApproved") -> str:
    return f"Периоды согласованы или закрыты, изменения запрещены: {_periods_text(ex.args[0])}"


def _username() -> str:
    user = getattr(g, "user", None)
    return getattr(user, "username", None) or "unknown"


def _periods_text(periods) -> str:
    return ", ".join(p.strftime("%m.%Y") for p in sorted(periods))


LOCK_PLAN = sa.text("SELECT pg_advisory_xact_lock(hashtext('planning.plan'))")

INSERT_LANDING = sa.text(
    "INSERT INTO planning.plan_landing (request_id, period, department, cost_item, amount, comment) "
    "VALUES (:request_id, :period, :department, :cost_item, :amount, :comment)"
)

# delta = new value from landing - current value (sum of existing records).
# A record is written when the amount or the comment changed (comment-only change -> amount 0).
INSERT_DELTAS = sa.text(
    """
    INSERT INTO planning.plan (period, department, cost_item, amount, comment, request_id, changed_by)
    SELECT l.period, l.department, l.cost_item,
           l.amount - COALESCE(c.amount, 0),
           l.comment,
           l.request_id, :changed_by
    FROM planning.plan_landing l
    LEFT JOIN (
        SELECT p.period, p.department, p.cost_item, SUM(p.amount) AS amount,
               (array_agg(p.comment ORDER BY p.id DESC))[1] AS comment
        FROM planning.plan p
        JOIN planning.plan_landing x
          ON x.request_id = :request_id
         AND (x.period, x.department, x.cost_item) = (p.period, p.department, p.cost_item)
        GROUP BY p.period, p.department, p.cost_item
    ) c USING (period, department, cost_item)
    WHERE l.request_id = :request_id
      AND (l.amount - COALESCE(c.amount, 0) <> 0 OR l.comment IS DISTINCT FROM c.comment)
    """
)

# Fact of the same month a year earlier, reported under the target period
SELECT_FACT_LAST_YEAR = sa.text(
    """
    SELECT t.period, f.department, f.cost_item, f.amount
    FROM unnest(CAST(:periods AS date[])) AS t (period)
    JOIN planning.fact f ON f.period = (t.period - INTERVAL '1 year')::date
    ORDER BY t.period, f.department, f.cost_item
    """
)

DELETE_LANDING = sa.text("DELETE FROM planning.plan_landing WHERE request_id = :request_id")

# Cells of the periods: plan cells plus cells that only have last year's actuals
# (a period without a plan still shows its rows, with plan amount 0)
SELECT_CURRENT = sa.text(
    """
    WITH plan AS (
        SELECT p.period, p.department, p.cost_item,
               SUM(p.amount) AS amount, MAX(p.changed_at) AS updated_at,
               (array_agg(p.comment ORDER BY p.id DESC))[1] AS comment
        FROM planning.plan p
        WHERE cardinality(CAST(:periods AS date[])) = 0 OR p.period = ANY(CAST(:periods AS date[]))
        GROUP BY p.period, p.department, p.cost_item
    ),
    fact AS (
        SELECT (f.period + INTERVAL '1 year')::date AS period, f.department, f.cost_item, f.amount
        FROM planning.fact f
        WHERE cardinality(CAST(:periods AS date[])) = 0
           OR (f.period + INTERVAL '1 year')::date = ANY(CAST(:periods AS date[]))
    ),
    cells AS (
        SELECT COALESCE(p.period, f.period)          AS period,
               COALESCE(p.department, f.department)  AS department,
               COALESCE(p.cost_item, f.cost_item)    AS cost_item,
               COALESCE(p.amount, 0)                 AS amount,
               p.updated_at,
               p.comment,
               f.amount                              AS fact_last_year
        FROM plan p
        FULL JOIN fact f
          ON (f.period, f.department, f.cost_item) = (p.period, p.department, p.cost_item)
    )
    SELECT c.*, COALESCE(s.status, 'draft') AS status
    FROM cells c
    LEFT JOIN planning.plan_period_status_current s ON s.period = c.period
    ORDER BY c.period, c.department, c.cost_item
    """
)

SELECT_PERIODS = sa.text(
    """
    SELECT p.period, COALESCE(s.status, 'draft') AS status
    FROM planning.plan_period p  -- plan periods + fact periods shifted one year ahead
    LEFT JOIN planning.plan_period_status_current s ON s.period = p.period
    ORDER BY p.period
    """
)

SELECT_APPROVED_IN_REQUEST = sa.text(
    """
    SELECT DISTINCT s.period
    FROM planning.plan_period_status_current s
    JOIN planning.plan_landing l ON l.period = s.period AND l.request_id = :request_id
    WHERE s.status IN ('approved', 'closed')
    """
)

SELECT_UNKNOWN_PERIODS = sa.text(
    """
    SELECT x.period
    FROM unnest(CAST(:periods AS date[])) AS x (period)
    WHERE NOT EXISTS (SELECT 1 FROM planning.plan p WHERE p.period = x.period)
    """
)

# Status changes are appended to the journal: draft -> approved -> closed.
# Only periods in work are approved (approved and closed ones get no new row).
UPSERT_APPROVED = sa.text(
    """
    INSERT INTO planning.plan_period_status (period, status, changed_by)
    SELECT x.period, 'approved', :changed_by
    FROM unnest(CAST(:periods AS date[])) AS x (period)
    LEFT JOIN planning.plan_period_status_current c ON c.period = x.period
    WHERE COALESCE(c.status, 'draft') = 'draft'
    RETURNING period
    """
)

INSERT_CLOSED = sa.text(
    """
    INSERT INTO planning.plan_period_status (period, status, changed_by)
    SELECT c.period, 'closed', :changed_by
    FROM planning.plan_period_status_current c
    WHERE c.status = 'approved' AND c.period = ANY(CAST(:periods AS date[]))
    RETURNING period
    """
)

UPDATE_REOPEN = sa.text(
    """
    INSERT INTO planning.plan_period_status (period, status, changed_by)
    SELECT c.period, 'draft', :changed_by
    FROM planning.plan_period_status_current c
    WHERE c.status = 'approved' AND c.period = ANY(CAST(:periods AS date[]))
    RETURNING period
    """
)

SELECT_CURRENT_FOR_REQUEST = sa.text(
    """
    SELECT p.period, p.department, p.cost_item,
           SUM(p.amount) AS amount, MAX(p.changed_at) AS updated_at,
           (array_agg(p.comment ORDER BY p.id DESC))[1] AS comment,
           'draft' AS status,
           MAX(f.amount) AS fact_last_year
    FROM planning.plan p
    JOIN planning.plan_landing l
      ON l.request_id = :request_id
     AND (l.period, l.department, l.cost_item) = (p.period, p.department, p.cost_item)
    LEFT JOIN planning.fact f
      ON f.period = (p.period - INTERVAL '1 year')::date
     AND (f.department, f.cost_item) = (p.department, p.cost_item)
    GROUP BY p.period, p.department, p.cost_item
    """
)


MAX_COMMENT = 1000


def _cell(change) -> dict | None:
    """Validate one change: characteristics + new amount + comment."""
    if not isinstance(change, dict):
        return None
    try:
        period = date.fromisoformat(change.get("period"))
    except (TypeError, ValueError):
        return None
    department, cost_item = change.get("department"), change.get("cost_item")
    amount = _money(change.get("amount"))
    if not (isinstance(department, str) and department.strip()):
        return None
    if not (isinstance(cost_item, str) and cost_item.strip()):
        return None
    if amount is None:
        return None
    comment = change.get("comment")
    if comment is not None:
        if not isinstance(comment, str) or len(comment) > MAX_COMMENT:
            return None
        comment = comment.strip() or None
    return {
        "period": period,
        "department": department,
        "cost_item": cost_item,
        "amount": amount,
        "comment": comment,
    }


def _money(value) -> Decimal | None:
    """JSON number -> Decimal with 2 decimals; None if not a finite number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return Decimal(str(value)).quantize(Decimal("0.01"))


def _row(r) -> dict:
    return {
        "period": r.period.isoformat(),
        "department": r.department,
        "cost_item": r.cost_item,
        "amount": float(r.amount),
        "updated_at": r.updated_at.isoformat() if r.updated_at else None,
        "comment": r.comment,
        "status": r.status,
        # actuals of the same month one year earlier (None if there are none)
        "fact_last_year": float(r.fact_last_year) if r.fact_last_year is not None else None,
    }
