"""REST API of the extension: served under /extensions/ssip/planning/.

Plan data has two categories: 'plan' ("План") and 'adjustment' ("Корректировка"). Per period
and category there are two independent settings:
- the period is open or closed for input (planning.plan_period_lock; no row = closed);
  the journal is per category, but periods are opened and closed as a whole;
- the approval status: draft -> submitted (sent for approval) -> approved; submitted -> draft
  (rejected), approved -> draft (reopened). 'closed' is a status of old data, read-only.
  Without journal rows the status is derived: 'not_started' ("Не начато"); the plan becomes
  'draft' once the period has been opened (start of planning, like a calendar process in SAC).
  The adjustment is started by hand when needed ("В работу": not_started -> draft, only with
  the plan approved), like an ad hoc task in SAC. Closing does not change the status.
Input into a category is allowed when its period is open and the category is in work; an
adjustment only while the period's plan is approved, so at most one category is in input.
The cell comment ("Примечание" on the page) is shared by the categories: the comment of the
cell's latest record. Separately, comments as in SAC (planning.plan_comment): threads on a
value of a category or on a whole row, only additions, saved at once.
"""
import math
import uuid
from datetime import date
from decimal import Decimal

import sqlalchemy as sa
from flask import g, request, Response
from flask_appbuilder.api import expose, permission_name, protect, safe
from superset import security_manager as sm
from superset_core.rest_api.api import RestApi
from superset_core.rest_api.decorators import api

from ..db import get_engine

# Shared by the API and the page: users need "can read on SsipPlanning".
PERMISSION_VIEW = "SsipPlanning"

CATEGORIES = ("plan", "adjustment")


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
        """Current values per cell: plan and adjustment (SUM(amount) per category)
        ---
        get:
          description: >-
            One row per (period, department, cost_item) with the sums of its plan and
            adjustment records, the shared comment and the statuses of both categories.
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
            rows = [_row(r) for r in conn.execute(SELECT_CELLS, {"periods": periods})]
        return self.response(200, result=rows)

    @expose("/periods", methods=("GET",))
    @protect()
    @safe
    @permission_name("read")
    def get_periods(self) -> Response:
        """Plan periods with the statuses of both categories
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
                {
                    "period": r.period.isoformat(),
                    "status": r.plan_status,
                    "adjustment_status": r.adjustment_status,
                    "plan_open": r.plan_open,
                    "adjustment_open": r.adjustment_open,
                }
                for r in conn.execute(SELECT_PERIODS)
            ]
        return self.response(200, result=periods)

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
            "cost_item": "...", "category": "plan", "amount": 150.0, "comment": "..."}, ...]}
            with the new values of the cells of a category ('plan' or 'adjustment',
            default 'plan'); "comment" is the cell's full comment (null or empty = no
            comment). They go to planning.plan_landing; one SQL statement writes
            delta = new - current into planning.plan (a record is added when the
            amount or the comment changed). Returns the request id, the number of
            records and the current rows of the cells.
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
                # Saves run one at a time, so each delta is computed from committed values
                conn.execute(LOCK_PLAN)
                conn.execute(INSERT_LANDING, landing)
                locked = conn.execute(SELECT_LOCKED_IN_REQUEST, params).all()
                if locked:
                    raise _CategoryLocked(locked)  # rolls back the landing rows
                deltas = conn.execute(INSERT_DELTAS, params).rowcount
                conn.execute(DELETE_LANDING, params)
                periods = sorted({c["period"] for c in landing})
                keys = {(c["period"], c["department"], c["cost_item"]) for c in landing}
                rows = [
                    _row(r)
                    for r in conn.execute(SELECT_CELLS, {"periods": periods})
                    if (r.period, r.department, r.cost_item) in keys
                ]
        except sa.exc.IntegrityError:
            return self.response_400(message="Ячейка указана в запросе несколько раз")
        except _CategoryLocked as ex:
            return self.response_400(message=_locked_message(ex.args[0]))
        return self.response(200, request_id=request_id, deltas=deltas, result=rows)

    @expose("/submit", methods=("POST",))
    @protect()
    @safe
    @permission_name("write")
    def submit(self) -> Response:
        """Send a category of periods for approval: input is closed
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...], "category": "plan"}. Periods of the
            category in work get status 'submitted' (an adjustment only if the plan of
            the period is approved or closed). Returns the submitted periods.
          responses:
            200:
              description: Submitted periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        return self._change_status("submit")

    @expose("/approve", methods=("POST",))
    @protect()
    @safe
    @permission_name("approve")
    def approve(self) -> Response:
        """Approve a submitted category of periods
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...], "category": "plan"}. Submitted periods
            of the category get status 'approved'. Returns the approved periods.
          responses:
            200:
              description: Approved periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        return self._change_status("approve")

    @expose("/reject", methods=("POST",))
    @protect()
    @safe
    @permission_name("approve")
    def reject(self) -> Response:
        """Reject a submitted category of periods: back to work (status 'draft')
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...], "category": "plan"}. Submitted periods
            of the category get status 'draft' again. Returns the rejected periods.
          responses:
            200:
              description: Rejected periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        return self._change_status("reject")

    @expose("/reopen", methods=("POST",))
    @protect()
    @safe
    @permission_name("approve")
    def reopen(self) -> Response:
        """Put a category of periods into work (status 'draft')
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...], "category": "plan"}. Approved periods
            of the category get status 'draft' again; an adjustment not started yet is
            started (its plan must be approved). Returns the changed periods.
          responses:
            200:
              description: Reopened periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        return self._change_status("reopen")

    @expose("/open", methods=("POST",))
    @protect()
    @safe
    @permission_name("close")
    def open_periods(self) -> Response:
        """Open whole periods (both categories) for input
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...]}. The periods become open for both
            categories (the approval status does not matter; a plan that has never been
            opened goes from 'not_started' to 'draft'). Returns the opened periods.
          responses:
            200:
              description: Opened periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        return self._change_lock(is_open=True)

    @expose("/close", methods=("POST",))
    @protect()
    @safe
    @permission_name("close")
    def close(self) -> Response:
        """Close whole periods (both categories) for input
        ---
        post:
          description: >-
            Body: {"periods": ["2027-01-01", ...]}. The periods become closed for both
            categories (the approval status does not matter). Returns the closed periods.
          responses:
            200:
              description: Closed periods
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        return self._change_lock(is_open=False)

    def _periods_and_category(self):
        """Body {"periods": [...], "category": ...} -> (periods, category) or an error response."""
        body = request.get_json(silent=True) or {}
        periods, category = body.get("periods"), body.get("category", "plan")
        if category not in CATEGORIES:
            return self.response_400(message=f"Некорректная категория: {category}")
        if not isinstance(periods, list) or not periods:
            return self.response_400(message="Ожидается непустой список periods")
        try:
            return sorted({date.fromisoformat(p) for p in periods}), category
        except (TypeError, ValueError):
            return self.response_400(message=f"Некорректные периоды: {periods}")

    def _change_lock(self, is_open: bool) -> Response:
        parsed = self._periods_and_category()
        if isinstance(parsed, Response):
            return parsed
        periods, _ = parsed  # whole periods: the category is not used
        params = {"periods": periods, "is_open": is_open, "changed_by": _username()}
        with get_engine().begin() as conn:
            conn.execute(LOCK_PLAN)  # no save can slip in while periods are opened/closed
            changed = set(conn.execute(INSERT_LOCK, params).scalars())
        if not changed:
            state = "закрытых" if is_open else "открытых"
            return self.response_400(message=f"Среди выбранных периодов нет {state}")
        return self.response(200, result=[p.isoformat() for p in sorted(changed)])

    def _change_status(self, action: str) -> Response:
        parsed = self._periods_and_category()
        if isinstance(parsed, Response):
            return parsed
        parsed, category = parsed

        from_statuses, to_status = TRANSITIONS[action]
        params = {
            "periods": parsed,
            "category": category,
            "from_statuses": list(from_statuses),
            "to_status": to_status,
            "changed_by": _username(),
        }
        with get_engine().begin() as conn:
            conn.execute(LOCK_PLAN)  # no save can slip in while statuses change
            # statuses change only in open periods
            closed = conn.execute(SELECT_CLOSED_PERIODS, params).scalars().all()
            if closed:
                return self.response_400(
                    message=f"Периоды закрыты, статусы менять нельзя: {_periods_text(closed)}"
                )
            if action == "submit" and category == "plan":
                unknown = conn.execute(SELECT_UNKNOWN_PERIODS, params).scalars().all()
                if unknown:
                    return self.response_400(
                        message=f"Нет данных плана за периоды: {_periods_text(unknown)}"
                    )
            changed = conn.execute(INSERT_STATUS, params).scalars().all()
        if not changed:
            return self.response_400(message=NOTHING_CHANGED[(action, category)])
        return self.response(200, result=[p.isoformat() for p in sorted(changed)])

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
            the target one. Nothing is written: the page puts them into the plan cells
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

    @expose("/comments", methods=("GET",))
    @protect()
    @safe
    @permission_name("read")
    def get_comments(self) -> Response:
        """Comments on cells and rows, oldest first
        ---
        get:
          description: >-
            Optional repeatable query parameter period=YYYY-MM-DD limits the comments to
            these periods (none = all periods). category is 'plan' / 'adjustment' for a
            comment on a value, null for a comment on the whole row.
          responses:
            200:
              description: Comments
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
            comments = [_comment(r) for r in conn.execute(SELECT_COMMENTS, {"periods": periods})]
        return self.response(200, result=comments)

    @expose("/comments", methods=("POST",))
    @protect()
    @safe
    @permission_name("read")  # plus "write" or "approve", checked below
    def add_comment(self) -> Response:
        """Add a comment on a cell value or a row; saved at once, without "Сохранить"
        ---
        post:
          description: >-
            Body: {"period": "2027-01-01", "department": "...", "cost_item": "...",
            "category": "plan" | "adjustment" | null, "text": "..."}. A comment on a value
            is allowed while its category is in work or submitted for approval; a comment
            on a row (category null) always. Needs "can write" (planner) or
            "can approve" (approver) on SsipPlanning. Author, time and value (saved
            value of the category, for a comment on a value) are set by the server.
            Returns the added comment.
          responses:
            200:
              description: Added comment
            400:
              $ref: '#/components/responses/400'
            401:
              $ref: '#/components/responses/401'
        """
        if not any(sm.can_access(p, PERMISSION_VIEW) for p in ("can_write", "can_approve")):
            return self.response_403()
        body = request.get_json(silent=True) or {}
        try:
            period = date.fromisoformat(body.get("period"))
        except (TypeError, ValueError):
            return self.response_400(message=f"Некорректный период: {body.get('period')}")
        department, cost_item = body.get("department"), body.get("cost_item")
        category, text = body.get("category"), body.get("text")
        if not all(isinstance(v, str) and v.strip() for v in (department, cost_item)):
            return self.response_400(message="Не указаны подразделение и статья")
        if category is not None and category not in CATEGORIES:
            return self.response_400(message=f"Некорректная категория: {category}")
        text = text.strip() if isinstance(text, str) else ""
        if not text or len(text) > MAX_COMMENT:
            return self.response_400(
                message=f"Комментарий должен быть от 1 до {MAX_COMMENT} символов"
            )
        params = {
            "period": period,
            "department": department,
            "cost_item": cost_item,
            "category": category,
            "text": text,
            "created_by": _username(),
        }
        with get_engine().begin() as conn:
            if category is not None:
                status = conn.execute(SELECT_CATEGORY_STATUS, params).scalar_one()
                if status not in COMMENT_STATUSES:
                    return self.response_400(
                        message="Комментарий к значению можно добавить, только когда "
                        f"{CATEGORY_LABEL[category]} в работе или на согласовании"
                    )
            row = conn.execute(INSERT_COMMENT, params).one()
        return self.response(200, result=_comment(row))


# Statuses of a category in which comments on its values can be added
COMMENT_STATUSES = ("draft", "submitted")


def _comment(r) -> dict:
    return {
        "id": r.id,
        "period": r.period.isoformat(),
        "department": r.department,
        "cost_item": r.cost_item,
        "category": r.category,
        "text": r.text,
        "value": None if r.value is None else float(r.value),
        "created_by": r.created_by,
        "created_at": r.created_at.isoformat(),
    }


# action -> (statuses the category may have, new status).
# 'not_started' -> 'draft' is the manual start of the adjustment (see INSERT_STATUS).
TRANSITIONS = {
    "submit": (("draft",), "submitted"),
    "approve": (("submitted",), "approved"),
    "reject": (("submitted",), "draft"),
    "reopen": (("approved", "not_started"), "draft"),
}

NOTHING_CHANGED = {
    ("submit", "plan"): "Среди выбранных периодов нет плана в работе",
    ("submit", "adjustment"):
        "Отправить можно корректировку в работе, когда план периода согласован",
    ("approve", "plan"): "Среди выбранных периодов нет плана на согласовании",
    ("approve", "adjustment"): "Среди выбранных периодов нет корректировки на согласовании",
    ("reject", "plan"): "Среди выбранных периодов нет плана на согласовании",
    ("reject", "adjustment"): "Среди выбранных периодов нет корректировки на согласовании",
    ("reopen", "plan"): "Среди выбранных периодов нет согласованного плана",
    ("reopen", "adjustment"):
        "В работу можно взять согласованную корректировку или не начатую, когда план согласован",
}

CATEGORY_LABEL = {"plan": "план", "adjustment": "корректировка"}


class _CategoryLocked(Exception):
    pass


def _locked_message(locked) -> str:
    parts = [
        f"{CATEGORY_LABEL[c]} {_periods_text([r.period for r in locked if r.category == c])}"
        for c in CATEGORIES
        if any(r.category == c for r in locked)
    ]
    return (
        "Ввод запрещён (период закрыт, категория не в работе, или, для "
        f"корректировки, план ещё не согласован): {'; '.join(parts)}"
    )


def _username() -> str:
    user = getattr(g, "user", None)
    return getattr(user, "username", None) or "unknown"


def _periods_text(periods) -> str:
    return ", ".join(p.strftime("%m.%Y") for p in sorted(periods))


LOCK_PLAN = sa.text("SELECT pg_advisory_xact_lock(hashtext('planning.plan'))")


def _current_status(status: str, period: str, category: str) -> str:
    """SQL: status from the journal; without rows it is derived.

    The plan starts ('draft') once its period has been opened. The adjustment is a separate
    step done only when needed (like an ad hoc task in SAC): it stays 'not_started' until it
    is started by hand ("В работу" writes 'draft' to the journal).
    """
    if category != "plan":
        return f"COALESCE({status}, 'not_started')"
    started = (
        "SELECT 1 FROM planning.plan_period_lock o "
        f"WHERE o.period = {period} AND o.category = 'plan' AND o.is_open"
    )
    return f"COALESCE({status}, CASE WHEN EXISTS ({started}) THEN 'draft' ELSE 'not_started' END)"


# Plan statuses in which the plan is in work (open for input when its period is open)
IN_WORK = "('draft', 'not_started')"

# Plan statuses after which the adjustment of the period can be entered and submitted:
# the plan is approved ('closed' - old data)
PLAN_APPROVED = "('approved', 'closed')"

# Current status and open/closed state of both categories per period (no lock row = closed)
STATUSES = f"""
    SELECT x.period,
           {_current_status("p.status", "x.period", "plan")} AS plan_status,
           {_current_status("a.status", "x.period", "adjustment")} AS adjustment_status,
           COALESCE(pl.is_open, false) AS plan_open,
           COALESCE(al.is_open, false) AS adjustment_open
    FROM {{periods}} AS x (period)
    LEFT JOIN planning.plan_period_status_current p
      ON p.period = x.period AND p.category = 'plan'
    LEFT JOIN planning.plan_period_status_current a
      ON a.period = x.period AND a.category = 'adjustment'
    LEFT JOIN planning.plan_period_lock_current pl
      ON pl.period = x.period AND pl.category = 'plan'
    LEFT JOIN planning.plan_period_lock_current al
      ON al.period = x.period AND al.category = 'adjustment'
"""

INSERT_LANDING = sa.text(
    "INSERT INTO planning.plan_landing "
    "(request_id, period, department, cost_item, category, amount, comment) "
    "VALUES (:request_id, :period, :department, :cost_item, :category, :amount, :comment)"
)

# Landing rows of a category that is not open for input: the period is closed for the
# category, or the category is not in work, or (adjustment) the plan is not approved yet
SELECT_LOCKED_IN_REQUEST = sa.text(
    f"""
    SELECT DISTINCT l.period, l.category
    FROM planning.plan_landing l
    JOIN ({STATUSES.format(periods="(SELECT DISTINCT period FROM planning.plan_landing "
                                   "WHERE request_id = :request_id)")}) s
      ON s.period = l.period
    WHERE l.request_id = :request_id
      AND CASE l.category
              WHEN 'plan' THEN NOT s.plan_open OR s.plan_status NOT IN {IN_WORK}
              ELSE NOT s.adjustment_open OR s.plan_status NOT IN {PLAN_APPROVED}
                   OR s.adjustment_status <> 'draft'
          END
    """
)

# delta = new value from landing - current value of the cell's category (sum of its records).
# A record is written when the amount or the shared comment of the cell (its latest record
# over both categories) changed; a comment-only change gives a record with amount 0.
INSERT_DELTAS = sa.text(
    """
    WITH current AS (
        SELECT p.period, p.department, p.cost_item,
               SUM(p.amount) FILTER (WHERE p.category = 'plan')       AS plan,
               SUM(p.amount) FILTER (WHERE p.category = 'adjustment') AS adjustment,
               (array_agg(p.comment ORDER BY p.id DESC))[1]           AS comment
        FROM planning.plan p
        JOIN planning.plan_landing x
          ON x.request_id = :request_id
         AND (x.period, x.department, x.cost_item) = (p.period, p.department, p.cost_item)
        GROUP BY p.period, p.department, p.cost_item
    ),
    delta AS (
        SELECT l.*,
               l.amount - COALESCE(CASE l.category WHEN 'plan' THEN c.plan
                                                   ELSE c.adjustment END, 0) AS delta,
               c.comment AS current_comment
        FROM planning.plan_landing l
        LEFT JOIN current c USING (period, department, cost_item)
        WHERE l.request_id = :request_id
    )
    INSERT INTO planning.plan
        (period, department, cost_item, category, amount, comment, request_id, changed_by)
    SELECT period, department, cost_item, category, delta, comment, request_id, :changed_by
    FROM delta
    WHERE delta <> 0 OR comment IS DISTINCT FROM current_comment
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

COMMENT_COLUMNS = (
    "id, period, department, cost_item, category, text, value, created_by, created_at"
)

SELECT_COMMENTS = sa.text(
    f"""
    SELECT {COMMENT_COLUMNS}
    FROM planning.plan_comment
    WHERE cardinality(CAST(:periods AS date[])) = 0 OR period = ANY(CAST(:periods AS date[]))
    ORDER BY id
    """
)

# value: saved value of the commented category (NULL for a comment on a row)
INSERT_COMMENT = sa.text(
    f"""
    INSERT INTO planning.plan_comment
        (period, department, cost_item, category, text, value, created_by)
    SELECT :period, :department, :cost_item, :category, :text,
           CASE WHEN :category IS NOT NULL THEN (
               SELECT COALESCE(SUM(p.amount), 0)
               FROM planning.plan p
               WHERE p.period = :period AND p.department = :department
                 AND p.cost_item = :cost_item AND p.category = :category
           ) END,
           :created_by
    RETURNING {COMMENT_COLUMNS}
    """
)

# Current status of one category of a period (derived when the journal has no rows)
SELECT_CATEGORY_STATUS = sa.text(
    f"""
    SELECT CASE :category WHEN 'plan' THEN s.plan_status ELSE s.adjustment_status END
    FROM ({STATUSES.format(periods="(VALUES (CAST(:period AS date)))")}) s
    """
)

DELETE_LANDING = sa.text("DELETE FROM planning.plan_landing WHERE request_id = :request_id")

# Cells of the periods: plan cells plus cells that only have last year's actuals
# (a period without a plan still shows its rows, with amounts 0)
SELECT_CELLS = sa.text(
    f"""
    WITH plan AS (
        SELECT p.period, p.department, p.cost_item,
               SUM(p.amount) FILTER (WHERE p.category = 'plan')       AS plan,
               SUM(p.amount) FILTER (WHERE p.category = 'adjustment') AS adjustment,
               MAX(p.changed_at) AS updated_at,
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
               COALESCE(p.plan, 0)                   AS plan,
               COALESCE(p.adjustment, 0)             AS adjustment,
               p.updated_at,
               p.comment,
               f.amount                              AS fact_last_year
        FROM plan p
        FULL JOIN fact f
          ON (f.period, f.department, f.cost_item) = (p.period, p.department, p.cost_item)
    )
    SELECT c.*,
           {_current_status("sp.status", "c.period", "plan")} AS plan_status,
           {_current_status("sj.status", "c.period", "adjustment")} AS adjustment_status,
           COALESCE(lp.is_open, false)  AS plan_open,
           COALESCE(lj.is_open, false)  AS adjustment_open
    FROM cells c
    LEFT JOIN planning.plan_period_status_current sp
      ON sp.period = c.period AND sp.category = 'plan'
    LEFT JOIN planning.plan_period_status_current sj
      ON sj.period = c.period AND sj.category = 'adjustment'
    LEFT JOIN planning.plan_period_lock_current lp
      ON lp.period = c.period AND lp.category = 'plan'
    LEFT JOIN planning.plan_period_lock_current lj
      ON lj.period = c.period AND lj.category = 'adjustment'
    ORDER BY c.period, c.department, c.cost_item
    """
)

SELECT_PERIODS = sa.text(
    # plan periods + fact periods shifted one year ahead
    STATUSES.format(periods="(SELECT period FROM planning.plan_period)") + " ORDER BY x.period"
)

SELECT_UNKNOWN_PERIODS = sa.text(
    """
    SELECT x.period
    FROM unnest(CAST(:periods AS date[])) AS x (period)
    WHERE NOT EXISTS (
        SELECT 1 FROM planning.plan p WHERE p.period = x.period AND p.category = 'plan'
    )
    """
)

# Requested periods that are closed for the category (its status cannot change there)
SELECT_CLOSED_PERIODS = sa.text(
    f"""
    SELECT s.period
    FROM ({STATUSES.format(periods="unnest(CAST(:periods AS date[]))")}) s
    WHERE NOT CASE :category WHEN 'plan' THEN s.plan_open ELSE s.adjustment_open END
    """
)

# Open / close whole periods: the journal is kept per category, so a row is added for each
# category of the period whose state changes
INSERT_LOCK = sa.text(
    f"""
    INSERT INTO planning.plan_period_lock (period, category, is_open, changed_by)
    SELECT s.period, c.category, :is_open, :changed_by
    FROM ({STATUSES.format(periods="unnest(CAST(:periods AS date[]))")}) s
    CROSS JOIN (VALUES ('plan'), ('adjustment')) AS c (category)
    WHERE CASE c.category WHEN 'plan' THEN s.plan_open
                          ELSE s.adjustment_open END <> :is_open
    RETURNING period
    """
)

# Status change of a category, appended to the journal (see TRANSITIONS).
# Only periods whose category has one of :from_statuses change. 'not_started' -> 'draft'
# is only the start of an adjustment; an adjustment is started and submitted only when the
# plan of the period is approved.
INSERT_STATUS = sa.text(
    f"""
    INSERT INTO planning.plan_period_status (period, category, status, changed_by)
    SELECT s.period, :category, :to_status, :changed_by
    FROM ({STATUSES.format(periods="unnest(CAST(:periods AS date[]))")}) s
    WHERE CASE :category WHEN 'plan' THEN s.plan_status
                         ELSE s.adjustment_status END = ANY(:from_statuses)
      AND NOT (:category = 'plan' AND s.plan_status = 'not_started')
      AND NOT (:category = 'adjustment'
               AND (:to_status = 'submitted' OR s.adjustment_status = 'not_started')
               AND s.plan_status NOT IN {PLAN_APPROVED})
    RETURNING period
    """
)


MAX_COMMENT = 1000


def _cell(change) -> dict | None:
    """Validate one change: characteristics + category + new amount + comment."""
    if not isinstance(change, dict):
        return None
    try:
        period = date.fromisoformat(change.get("period"))
    except (TypeError, ValueError):
        return None
    department, cost_item = change.get("department"), change.get("cost_item")
    category = change.get("category", "plan")
    amount = _money(change.get("amount"))
    if not (isinstance(department, str) and department.strip()):
        return None
    if not (isinstance(cost_item, str) and cost_item.strip()):
        return None
    if category not in CATEGORIES or amount is None:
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
        "category": category,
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
        "plan": float(r.plan),
        "adjustment": float(r.adjustment),
        "updated_at": r.updated_at.isoformat() if r.updated_at else None,
        "comment": r.comment,
        "status": r.plan_status,
        "adjustment_status": r.adjustment_status,
        # period open for input, per category
        "plan_open": r.plan_open,
        "adjustment_open": r.adjustment_open,
        # actuals of the same month one year earlier (None if there are none)
        "fact_last_year": float(r.fact_last_year) if r.fact_last_year is not None else None,
    }
