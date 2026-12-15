import React, { useEffect, useState } from "react";
import PeriodFilter from "./PeriodFilter";
import CommentCell, { CellComment } from "./CommentCell";

/**
 * Approval status: not_started ("Не начато") -> draft ("В работе") -> submitted ("На согласовании")
 * -> approved ("Согласовано"); submitted -> draft (rejected), approved -> draft (reopened).
 * The adjustment is started by hand ("В работу", once the plan is approved).
 * closed ("Закрыто") is only in old data. Opening periods for input is a separate setting.
 */
type PeriodStatus = "not_started" | "draft" | "submitted" | "approved" | "closed";

/** Plan in work: input is allowed when the period is open */
const inWork = (status: PeriodStatus) => status === "draft" || status === "not_started";
/** Plan approved: the adjustment of the period can be entered */
const planDone = (status: PeriodStatus) => status === "approved" || status === "closed";

const STATUS_LABEL: Record<PeriodStatus, string> = {
  not_started: "Не начато",
  draft: "В работе",
  submitted: "На согласовании",
  approved: "Согласовано",
  closed: "Закрыто",
};

// Status badges: light background + softer text (green and blue are toned down)
const STATUS_COLORS: Record<PeriodStatus, React.CSSProperties> = {
  not_started: { background: "#F3F4F6", color: "#6B7280" },
  draft: { background: "#DBEAFE", color: "#2563EB" },
  submitted: { background: "#FEF3C7", color: "#B45309" },
  approved: { background: "#DCFCE7", color: "#16A34A" },
  closed: { background: "#E5E7EB", color: "#374151" },
};

/** Plan data categories. An adjustment is open for input only while the plan is approved or closed */
type Category = "plan" | "adjustment";

const CATEGORY_LABEL: Record<Category, string> = { plan: "План", adjustment: "Корректировка" };
// Accusative, for confirmations ("Согласовать план / корректировку ...")
const CATEGORY_OBJECT: Record<Category, string> = { plan: "план", adjustment: "корректировку" };
const STATUS_FIELD = { plan: "status", adjustment: "adjustment_status" } as const;

type PlanRow = {
  period: string;
  department: string;
  cost_item: string;
  plan: number;
  adjustment: number;
  updated_at: string | null;
  /** Shared by both categories: the comment of the cell's latest record */
  comment: string | null;
  /** Status of the plan */
  status: PeriodStatus;
  adjustment_status: PeriodStatus;
  /** Period open for input, per category (closed by default) */
  plan_open: boolean;
  adjustment_open: boolean;
  /** Actuals of the same month one year earlier */
  fact_last_year: number | null;
};

// New value of a cell of a category; the server computes delta = new - current and appends a
// record to the plan table (also when only the comment changed)
type Change = Pick<PlanRow, "period" | "department" | "cost_item" | "comment"> & {
  category: Category;
  amount: number;
};

type PeriodInfo = Pick<PlanRow, "period" | "status" | "adjustment_status" | "plan_open" | "adjustment_open">;

/**
 * The category of a row open for input (at most one), null = read-only: the period is open for
 * the category and the category is in work; an adjustment only once the plan is approved
 */
const openCategory = (r: PeriodInfo): Category | null => {
  if (inWork(r.status)) return r.plan_open ? "plan" : null;
  return planDone(r.status) && r.adjustment_open && r.adjustment_status === "draft" ? "adjustment" : null;
};

/** Comments can be added to a value cell while its category is in work or submitted for approval */
const canCommentCell = (r: PlanRow, category: Category) =>
  r[STATUS_FIELD[category]] === "draft" || r[STATUS_FIELD[category]] === "submitted";

/** Comment as stored: trimmed, empty = null */
const normalizeComment = (text: string): string | null => text.trim() || null;

/** A cell is identified by its characteristics */
const keyOf = (r: Pick<PlanRow, "period" | "department" | "cost_item">) =>
  `${r.period}|${r.department}|${r.cost_item}`;

// Top node of the department hierarchy (display only: nodes show no values)
const ORG_NAME = "ООО ГлавПром";
const ORG_NODE = "__org__";
// Indent of one hierarchy level, px
const LEVEL_INDENT = 16;

// Period checked in the filter when the page opens
const DEFAULT_PERIOD = "2027-01-01";

const API_URL = "/extensions/ssip/planning/plan";
const PERIODS_URL = "/extensions/ssip/planning/periods";
const SUBMIT_URL = "/extensions/ssip/planning/submit";
const APPROVE_URL = "/extensions/ssip/planning/approve";
const REJECT_URL = "/extensions/ssip/planning/reject";
const REOPEN_URL = "/extensions/ssip/planning/reopen";
const OPEN_URL = "/extensions/ssip/planning/open";
const CLOSE_URL = "/extensions/ssip/planning/close";
const FACT_LAST_YEAR_URL = "/extensions/ssip/planning/fact-last-year";
const COMMENTS_URL = "/extensions/ssip/planning/comments";

/** Comment as the API returns it; category null = comment on the whole row */
type ApiComment = Pick<PlanRow, "period" | "department" | "cost_item"> & {
  category: Category | null;
  text: string;
  /** Saved value of the category when the comment was added; null for a row */
  value: number | null;
  created_by: string;
  created_at: string;
};

/** Key of a comment thread: cell key + "|plan", "|adjustment" (value) or "|row" (whole row) */
const commentKeyOf = (c: Pick<ApiComment, "period" | "department" | "cost_item" | "category">) =>
  `${keyOf(c)}|${c.category ?? "row"}`;

const money = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const toCellComment = (c: ApiComment): CellComment => ({
  author: c.created_by,
  at: new Date(c.created_at),
  text: c.text,
  value: c.value === null ? null : money.format(c.value),
});
const month = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });

// CSRF token rendered into the page by the backend (required by Superset for POST)
const csrfToken = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? "";

// Permissions of the user on SsipPlanning, rendered by the backend: buttons of the others are
// hidden (the API checks them anyway). write - input and submit, approve - approve / reject /
// back to work, close - open / close periods; comments - write or approve
const permissions = new Set(
  (document.querySelector<HTMLMetaElement>('meta[name="permissions"]')?.content ?? "").split(" "),
);
const canWrite = permissions.has("write");
const canApprove = permissions.has("approve");
const canClose = permissions.has("close");
const canComment = canWrite || canApprove;

/** "1 200 000,50" -> 1200000.5; null if not a number */
const parseAmount = (text: string): number | null => {
  const normalized = text.replace(/[\s ]/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Number(normalized);
};

const styles: Record<string, React.CSSProperties> = {
  // Colors close to SAP Analytics Cloud: dark blue top bar, light grey-blue header band, blue accent
  page: { fontFamily: "Inter, Helvetica, Arial, sans-serif", color: "#32363A", background: "#F7F7F7", minHeight: "100vh" },
  header: { display: "flex", alignItems: "center", gap: 24, padding: "0 24px", height: 48, background: "#354A5F", color: "#fff" },
  back: { color: "#D1E8FF", textDecoration: "none", fontSize: 14 },
  title: { margin: 0, fontSize: 16, fontWeight: 600 },
  // Period filter and action bar
  subheader: { padding: "12px 24px", background: "#EFF4F9", borderBottom: "1px solid #D9E2EA" },
  main: { padding: 24 },
  toolbar: { display: "flex", alignItems: "center", gap: 12, marginBottom: 16, fontSize: 14 },
  button: {
    padding: "6px 16px", fontSize: 14, borderRadius: 4, border: "1px solid #d9d9d9", background: "#fff", cursor: "pointer",
    whiteSpace: "nowrap",
  },
  iconButton: {
    width: 32, height: 32, padding: 0, fontSize: 18, lineHeight: "30px", borderRadius: 4,
    border: "1px solid #d9d9d9", background: "#fff", color: "#0A6ED1", cursor: "pointer",
  },
  // Hierarchy node: chevron + name, like a hierarchy in SAC tables
  nodeToggle: {
    display: "inline-flex", alignItems: "center", gap: 6, padding: 0, border: "none", background: "none",
    font: "inherit", color: "inherit", cursor: "pointer",
  },
  chevron: { flex: "none", color: "#32363A", transition: "transform 0.1s" },
  messages: { display: "flex", flexWrap: "wrap", gap: 16, marginTop: 8, fontSize: 14 },
  primary: { background: "#0A6ED1", borderColor: "#0A6ED1", color: "#fff" },
  disabled: { opacity: 0.5, cursor: "default" },
  table: { borderCollapse: "collapse", background: "#fff", minWidth: 640, fontSize: 14 },
  // Header stays on screen while scrolling (shadow instead of border: borders of sticky cells scroll away)
  th: {
    textAlign: "left", padding: "10px 16px", background: "#f5f5f5", fontWeight: 600,
    position: "sticky", top: 0, zIndex: 2, boxShadow: "inset 0 -1px 0 #e8e8e8",
  },
  td: { padding: "6px 16px", borderBottom: "1px solid #f0f0f0" },
  num: { textAlign: "right", fontVariantNumeric: "tabular-nums" },
  comment: { width: 280, padding: "4px 8px", fontSize: 14, border: "1px solid #d9d9d9", borderRadius: 4 },
  input: { width: 140, padding: "4px 8px", fontSize: 14, textAlign: "right", border: "1px solid #d9d9d9", borderRadius: 4, fontVariantNumeric: "tabular-nums" },
  changed: { background: "#fffbe6", borderColor: "#faad14" },
  // approved / closed periods: values look like plain text (no fill, no border)
  readOnly: { background: "transparent", borderColor: "transparent", outline: "none", cursor: "default" },
  statusBadge: {
    display: "inline-block", padding: "2px 10px", borderRadius: 999, fontSize: 13, lineHeight: "20px", whiteSpace: "nowrap",
  },
  select: { padding: "5px 8px", fontSize: 14, borderRadius: 4, border: "1px solid #d9d9d9", background: "#fff" },
  divider: { alignSelf: "stretch", width: 1, margin: "2px 4px", background: "#C5D1DD" },
  // Action bar in the SAP style: groups with a caption on top, separated by vertical lines
  actionBar: { display: "inline-flex", alignItems: "stretch", gap: 12 },
  group: { display: "flex", flexDirection: "column", gap: 4 },
  groupCaption: { fontSize: 12, color: "#6A6D70" },
  groupItems: { display: "flex", alignItems: "center", gap: 8 },
  invalid: { background: "#fff1f0", borderColor: "#ff4d4f" },
};

/** Group of the action bar: caption on top, controls below */
const ToolbarGroup: React.FC<{ caption: string; children: React.ReactNode }> = ({ caption, children }) => (
  <div style={styles.group}>
    <span style={styles.groupCaption}>{caption}</span>
    <div style={styles.groupItems}>{children}</div>
  </div>
);

const PlanningPage: React.FC = () => {
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [periods, setPeriods] = useState<PeriodInfo[]>([]);
  // Checked periods in the filter; empty = all periods
  const [selectedPeriods, setSelectedPeriods] = useState<string[]>([DEFAULT_PERIOD]);
  // Text typed into amount / comment cells, by category and cell key (only cells the user touched)
  const [edits, setEdits] = useState<Record<Category, Record<string, string>>>({ plan: {}, adjustment: {} });
  const [commentEdits, setCommentEdits] = useState<Record<string, string>>({});
  // Comments as in SAC (planning.plan_comment), by thread key (see commentKeyOf); a new comment is
  // saved at once, without "Сохранить"
  const [cellComments, setCellComments] = useState<Record<string, CellComment[]>>({});
  /** Saves a comment; true when saved (the popover then clears its input) */
  const addCellComment = async (r: PlanRow, category: Category | null, text: string): Promise<boolean> => {
    setError("");
    try {
      const res = await fetch(COMMENTS_URL, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken },
        body: JSON.stringify({ period: r.period, department: r.department, cost_item: r.cost_item, category, text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || `Сервер ответил ${res.status}`);
      const added: ApiComment = data.result;
      const key = commentKeyOf(added);
      setCellComments(prev => ({ ...prev, [key]: [...(prev[key] ?? []), toCellComment(added)] }));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };
  // Selected comment cell (the toolbar button "Комментарий" acts on it) and the cell whose popover is open
  const [selectedComment, setSelectedComment] = useState<string | null>(null);
  const [openComment, setOpenComment] = useState<string | null>(null);
  /** Props of a comment cell: a value of a category of the row, or the whole row (category null) */
  const commentProps = (r: PlanRow, category: Category | null, canAdd: boolean) => {
    const commentKey = commentKeyOf({ ...r, category });
    return {
      comments: cellComments[commentKey] ?? [],
      onAdd: (text: string) => addCellComment(r, category, text),
      canAdd,
      onSelect: () => setSelectedComment(commentKey),
      open: openComment === commentKey,
      setOpen: (open: boolean) => setOpenComment(prev => (open ? commentKey : prev === commentKey ? null : prev)),
    };
  };
  /**
   * The toolbar button opens the popover of the selected cell when a comment can be added there
   * (by the current status) or it already has comments to read
   */
  const canOpenSelectedComment = (() => {
    if (!selectedComment) return false;
    if (cellComments[selectedComment]?.length) return true;
    if (!canComment) return false;
    const suffix = selectedComment.slice(selectedComment.lastIndexOf("|") + 1);
    if (suffix === "row") return true;
    const row = rows.find(r => `${keyOf(r)}|${suffix}` === selectedComment);
    return row !== undefined && canCommentCell(row, suffix as Category);
  })();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  // Category the status buttons act on
  const [statusCategory, setStatusCategory] = useState<Category>("plan");
  // Bumped to reload the rows from the server
  const [reloadTick, setReloadTick] = useState(0);
  // Collapsed nodes of the department hierarchy (ORG_NODE or a department); all expanded at first
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggleNode = (node: string) =>
    setCollapsed(prev => {
      const next = new Set(prev);
      if (!next.delete(node)) next.add(node);
      return next;
    });

  const getJson = async (url: string) => {
    const res = await fetch(url, { credentials: "same-origin" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `Сервер ответил ${res.status}`);
    return data.result;
  };

  // Periods for the filter (with their statuses)
  useEffect(() => {
    getJson(PERIODS_URL)
      .then(setPeriods)
      .catch(err => setError(err instanceof Error ? err.message : String(err)));
  }, [reloadTick]);

  // Plan rows of the checked periods (or of all periods)
  const periodsKey = selectedPeriods.join(",");
  useEffect(() => {
    const query = new URLSearchParams(selectedPeriods.map(p => ["period", p])).toString();
    setLoading(true);
    setError("");
    setSelectedComment(null);
    setOpenComment(null);
    Promise.all([
      getJson(query ? `${API_URL}?${query}` : API_URL),
      getJson(query ? `${COMMENTS_URL}?${query}` : COMMENTS_URL),
    ])
      .then(([loadedRows, comments]: [PlanRow[], ApiComment[]]) => {
        const threads: Record<string, CellComment[]> = {};
        for (const c of comments) {
          const key = commentKeyOf(c);
          threads[key] = [...(threads[key] ?? []), toCellComment(c)];
        }
        setRows(loadedRows);
        setCellComments(threads);
      })
      .catch(err => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [periodsKey, reloadTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const noEdits = { plan: {}, adjustment: {} };
  const hasEdits =
    Object.keys(edits.plan).length > 0 ||
    Object.keys(edits.adjustment).length > 0 ||
    Object.keys(commentEdits).length > 0;

  const changePeriods = (next: string[]) => {
    if (hasEdits && !window.confirm("Есть несохранённые изменения. Сбросить их?")) return;
    setEdits(noEdits);
    setCommentEdits({});
    setMessage("");
    setSelectedPeriods(next);
  };

  // Reload periods and rows from the server, keeping the checked periods
  const refresh = () => {
    if (hasEdits && !window.confirm("Есть несохранённые изменения. Сбросить их?")) return;
    setEdits(noEdits);
    setCommentEdits({});
    setMessage("");
    setReloadTick(t => t + 1);
  };

  const changes: Change[] = [];
  let hasInvalid = false;
  for (const row of rows) {
    const key = keyOf(row);
    const category = openCategory(row);
    if (category === null || (!(key in edits[category]) && !(key in commentEdits))) continue;
    const value = key in edits[category] ? parseAmount(edits[category][key]) : row[category];
    const comment = key in commentEdits ? normalizeComment(commentEdits[key]) : row.comment;
    if (value === null) hasInvalid = true;
    else if (value !== row[category] || comment !== row.comment)
      changes.push({ period: row.period, department: row.department, cost_item: row.cost_item, category, amount: value, comment });
  }

  const amountOf = (row: PlanRow, category: Category) => {
    const key = keyOf(row);
    return key in edits[category] ? parseAmount(edits[category][key]) ?? row[category] : row[category];
  };
  const canSave = changes.length > 0 && !hasInvalid && !saving;
  const idle = !hasEdits && !saving;
  // Periods of the filter (checked ones, or all) matching the condition
  const filterPeriods = (match: (p: PeriodInfo) => boolean) =>
    periods
      .filter(p => match(p) && (selectedPeriods.length === 0 || selectedPeriods.includes(p.period)))
      .map(p => p.period);
  const statusOf = (p: PeriodInfo) => p[STATUS_FIELD[statusCategory]];
  // Statuses change only in open periods
  const isOpen = (p: PeriodInfo) => (statusCategory === "plan" ? p.plan_open : p.adjustment_open);
  const submitPeriods =
    statusCategory === "plan"
      ? // plan in work, on the page (only periods with rows can be submitted)
        Array.from(new Set(rows.filter(r => r.status === "draft" && isOpen(r)).map(r => r.period))).sort()
      : // adjustment in work with data, its plan approved or closed
        filterPeriods(p => p.adjustment_status === "draft" && planDone(p.status) && isOpen(p));
  // Submitted ones are approved or rejected (back to work)
  const decidePeriods = filterPeriods(p => statusOf(p) === "submitted" && isOpen(p));
  // Approved ones can be returned to work; a not started adjustment is started (plan approved)
  const reopenPeriods = filterPeriods(
    p =>
      isOpen(p) &&
      (statusOf(p) === "approved" ||
        (statusCategory === "adjustment" && statusOf(p) === "not_started" && planDone(p.status)))
  );
  // Opening / closing applies to whole periods (both categories), whatever the status
  const openPeriods = filterPeriods(p => !p.plan_open || !p.adjustment_open);
  const closePeriods = filterPeriods(p => p.plan_open || p.adjustment_open);
  // Copy targets come from the filter (a new period has no plan rows yet)
  const copyPeriods = filterPeriods(p => inWork(p.status) && p.plan_open);
  const canCopy = copyPeriods.length > 0 && idle;

  const save = async () => {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken },
        body: JSON.stringify({ changes }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || `Сервер ответил ${res.status}`);
      const saved: PlanRow[] = data.result;
      const byKey = new Map(saved.map(r => [keyOf(r), r]));
      // Statuses are per period: apply the saved ones to all rows and to the filter
      // (the first adjustment data turns its "Не начато" into "В работе")
      const savedByPeriod = new Map(saved.map(r => [r.period, r]));
      const withStatuses = <T extends PeriodInfo>(p: T): T => {
        const s = savedByPeriod.get(p.period);
        return s ? { ...p, status: s.status, adjustment_status: s.adjustment_status } : p;
      };
      setRows(prev => prev.map(r => withStatuses(byKey.get(keyOf(r)) ?? r)));
      setPeriods(prev => prev.map(withStatuses));
      setEdits(noEdits);
      setCommentEdits({});
      setMessage(`Сохранено записей: ${data.deltas}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  /**
   * Change of a period setting of the selected category: its status (draft <-> approved)
   * or open/closed for input
   */
  const changePeriodState = async (
    url: string,
    list: string[],
    change: { status: PeriodStatus } | { open: boolean },
    question: string,
    done: string,
  ) => {
    const category = statusCategory;
    // A status belongs to the selected category; opening / closing applies to the whole period.
    // Opening starts the plan: "Не начато" becomes "В работе" (the adjustment is started by
    // hand with "В работу"; closing keeps the statuses)
    const update = <T extends PeriodInfo>(p: T): T => {
      if ("status" in change) return { ...p, [STATUS_FIELD[category]]: change.status };
      return {
        ...p,
        plan_open: change.open,
        adjustment_open: change.open,
        status: change.open && p.status === "not_started" ? "draft" : p.status,
      };
    };
    const what = "status" in change ? `${CATEGORY_OBJECT[category]} за периоды` : "периоды";
    if (!window.confirm(`${question} ${what}: ${list.map(p => month.format(new Date(p))).join(", ")}?`)) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken },
        body: JSON.stringify({ periods: list, category }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || `Сервер ответил ${res.status}`);
      const changed = new Set<string>(data.result);
      setRows(prev => prev.map(r => (changed.has(r.period) ? update(r) : r)));
      setPeriods(prev => prev.map(p => (changed.has(p.period) ? update(p) : p)));
      setMessage(`${done}: ${changed.size}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const submit = () =>
    changePeriodState(SUBMIT_URL, submitPeriods, { status: "submitted" },
      "Отправить на согласование (ввод будет закрыт)", "Отправлено на согласование периодов");
  const approve = () =>
    changePeriodState(APPROVE_URL, decidePeriods, { status: "approved" }, "Согласовать", "Согласовано периодов");
  const reject = () =>
    changePeriodState(REJECT_URL, decidePeriods, { status: "draft" },
      "Отклонить (вернуть в работу)", "Отклонено периодов");
  const reopen = () =>
    changePeriodState(REOPEN_URL, reopenPeriods, { status: "draft" },
      "Взять в работу (ввод будет разрешён)", "Взято в работу периодов");
  const open = () =>
    changePeriodState(OPEN_URL, openPeriods, { open: true }, "Открыть для ввода", "Открыто периодов");
  const close = () =>
    changePeriodState(CLOSE_URL, closePeriods, { open: false }, "Закрыть для ввода", "Закрыто периодов");

  /**
   * Status / period button. Like in SAC, it acts on one explicit context: enabled only when exactly
   * one period is selected in the filter (and the action applies to it)
   */
  const singlePeriod = selectedPeriods.length === 1;
  const periodButton = (label: string, list: string[], onClick: () => void) => {
    const enabled = singlePeriod && list.length > 0 && idle;
    const hint = !singlePeriod
      ? "Выберите один период"
      : hasEdits
        ? "Сначала сохраните или отмените изменения"
        : undefined;
    return (
      <button
        type="button"
        title={hint}
        style={{ ...styles.button, ...(enabled ? {} : styles.disabled) }}
        disabled={!enabled}
        onClick={onClick}
      >
        {label}
      </button>
    );
  };

  // Puts last year's actuals into the cells as unsaved edits (nothing is written to the DB):
  // "Сохранить" saves them like manual input, "Отменить" discards them.
  const copyFromFact = async () => {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const query = new URLSearchParams(copyPeriods.map(p => ["period", p])).toString();
      const cells: (Pick<PlanRow, "period" | "department" | "cost_item"> & { amount: number })[] = await getJson(
        `${FACT_LAST_YEAR_URL}?${query}`,
      );
      if (!cells.length) throw new Error("Нет факта прошлого года за выбранные периоды");
      const known = new Set(rows.map(keyOf));
      // Cells without a plan row yet (e.g. a new period) get a row on the page with amounts 0
      // (statuses and open/closed state come from the period: copying is only into open plan periods in work)
      const periodInfo = new Map(periods.map(p => [p.period, p]));
      const added: PlanRow[] = cells
        .filter(c => !known.has(keyOf(c)))
        .map(c => ({
          status: "not_started", adjustment_status: "not_started", plan_open: true, adjustment_open: false,
          ...periodInfo.get(c.period),
          period: c.period, department: c.department, cost_item: c.cost_item, plan: 0, adjustment: 0,
          updated_at: null, comment: null, fact_last_year: c.amount,
        }));
      if (added.length) {
        setRows(prev => [...prev, ...added].sort((a, b) => keyOf(a).localeCompare(keyOf(b), "ru")));
      }
      setEdits(prev => {
        const plan = { ...prev.plan };
        for (const c of cells) plan[keyOf(c)] = money.format(c.amount);
        return { ...prev, plan };
      });
      // Copying is allowed only without edits, so the saved plan is the current value of a cell
      const savedPlan = new Map(rows.map(r => [keyOf(r), r.plan]));
      const differs = cells.some(c => c.amount !== (savedPlan.get(keyOf(c)) ?? 0));
      setMessage(
        differs
          ? `Подставлен факт прошлого года в ячеек: ${cells.length}. Проверьте и нажмите «Сохранить»`
          : "Значения совпадают с сохранённым планом, сохранять нечего",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    const hadAddedRows = rows.some(r => r.updated_at === null); // server rows always have updated_at
    setEdits(noEdits);
    setCommentEdits({});
    if (hadAddedRows) setReloadTick(t => t + 1); // drop rows added on the page by copying
    setError("");
    setMessage("");
  };

  // Departments of the rows: children of the ORG_NAME node
  const departments = Array.from(new Set(rows.map(r => r.department))).sort((a, b) => a.localeCompare(b, "ru"));

  /** Hierarchy node row (ORG_NAME or a department): name with a chevron and read-only sums of its rows */
  const nodeRow = (node: string, name: string, level: number, nodeRows: PlanRow[]) => {
    const expanded = !collapsed.has(node);
    const sum = (value: (r: PlanRow) => number) => nodeRows.reduce((total, r) => total + value(r), 0);
    const plan = sum(r => amountOf(r, "plan"));
    const adjustment = sum(r => amountOf(r, "adjustment"));
    return (
      // Nodes as in SAC: regular weight on a light background, the top node (grand total) a bit darker
      <tr key={`node:${node}`} style={{ background: level === 0 ? "#EEF2F6" : "#F7F9FB" }}>
        <td style={{ ...styles.td, paddingLeft: 16 + level * LEVEL_INDENT, whiteSpace: "nowrap" }}>
          <button
            type="button"
            style={styles.nodeToggle}
            onClick={() => toggleNode(node)}
            aria-expanded={expanded}
            title={expanded ? "Свернуть" : "Развернуть"}
          >
            <Chevron expanded={expanded} />
            {name}
          </button>
        </td>
        <td style={styles.td} colSpan={2} />
        <td style={{ ...styles.td, ...styles.num, color: "#595959" }}>{money.format(sum(r => r.fact_last_year ?? 0))}</td>
        <td style={{ ...styles.td, ...styles.num, paddingRight: 25 }}>{money.format(plan)}</td>
        <td style={{ ...styles.td, ...styles.num, paddingRight: 25 }}>{money.format(adjustment)}</td>
        <td style={{ ...styles.td, ...styles.num, paddingRight: 25 }}>{money.format(plan + adjustment)}</td>
        <td style={styles.td} colSpan={3} />
      </tr>
    );
  };

  /** Data row of a cell (leaf under its department node) */
  const dataRow = (r: PlanRow) => {
    const key = keyOf(r);
    // Without "write" the row is read-only
    const open = canWrite ? openCategory(r) : null;
    const amountCell = (category: Category) => {
      const text = edits[category][key];
      const edited = text !== undefined;
      const value = edited ? parseAmount(text) : r[category];
      const isLocked = open !== category;
      const inputStyle = {
        ...styles.input,
        ...(isLocked ? styles.readOnly : {}),
        ...(value === null ? styles.invalid : value !== r[category] ? styles.changed : {}),
      };
      return (
        <CommentCell
          style={{ ...styles.td, ...styles.num }}
          {...commentProps(r, category, canComment && canCommentCell(r, category))}
        >
          <input
            style={inputStyle}
            inputMode="decimal"
            value={edited ? text : money.format(r[category])}
            onChange={e => setEdits(prev => ({ ...prev, [category]: { ...prev[category], [key]: e.target.value } }))}
            onKeyDown={e => e.key === "Enter" && canSave && save()}
            readOnly={isLocked}
            tabIndex={isLocked ? -1 : undefined}
            disabled={saving}
          />
        </CommentCell>
      );
    };
    const commentEdited = key in commentEdits;
    const commentStyle = {
      ...styles.comment,
      ...(open === null ? styles.readOnly : {}),
      ...(commentEdited && normalizeComment(commentEdits[key]) !== r.comment ? styles.changed : {}),
    };
    const badge = (status: PeriodStatus) => (
      <td style={styles.td}>
        <span style={{ ...styles.statusBadge, ...STATUS_COLORS[status] }}>{STATUS_LABEL[status]}</span>
      </td>
    );
    return (
      <tr key={key}>
        <td style={styles.td} />
        <td style={styles.td}>{month.format(new Date(r.period))}</td>
        <CommentCell
          style={styles.td}
          {...commentProps(r, null, canComment)}
        >
          {r.cost_item}
        </CommentCell>
        <td style={{ ...styles.td, ...styles.num, color: "#595959" }}>
          {r.fact_last_year === null ? "—" : money.format(r.fact_last_year)}
        </td>
        {amountCell("plan")}
        {amountCell("adjustment")}
        <td style={{ ...styles.td, ...styles.num, paddingRight: 25 }}>
          {money.format(amountOf(r, "plan") + amountOf(r, "adjustment"))}
        </td>
        {badge(r.status)}
        {badge(r.adjustment_status)}
        <td style={styles.td}>
          <input
            style={commentStyle}
            maxLength={1000}
            value={commentEdited ? commentEdits[key] : r.comment ?? ""}
            onChange={e => setCommentEdits(prev => ({ ...prev, [key]: e.target.value }))}
            onKeyDown={e => e.key === "Enter" && canSave && save()}
            title={r.comment ?? undefined}
            readOnly={open === null}
            disabled={saving}
          />
        </td>
      </tr>
    );
  };

  return (
    <div style={styles.page}>
      <header style={styles.header}>
        <a href="/superset/welcome/" style={styles.back}>← Superset</a>
        <h1 style={styles.title}>Планирование</h1>
      </header>
      <div style={styles.subheader}>
        <div style={styles.toolbar}>
          <span>Период:</span>
          <PeriodFilter
            periods={periods.map(p => p.period)}
            selected={selectedPeriods}
            onChange={changePeriods}
            format={p => month.format(new Date(p))}
            disabled={saving}
          />
          <button
            type="button"
            style={{ ...styles.iconButton, ...(saving || loading ? styles.disabled : {}) }}
            onClick={refresh}
            disabled={saving || loading}
            title="Обновить данные"
            aria-label="Обновить данные"
          >
            ↻
          </button>
        </div>
        {!loading && (
          <>
            <div style={{ ...styles.toolbar, marginBottom: 0 }}>
              <div style={styles.actionBar}>
                {[
                  canWrite && (
                    <ToolbarGroup key="data" caption="Данные">
                      <button
                        type="button"
                        style={{ ...styles.button, ...styles.primary, ...(canSave ? {} : styles.disabled) }}
                        disabled={!canSave}
                        onClick={save}
                      >
                        {saving ? "Сохранение…" : "Сохранить"}
                      </button>
                      <button
                        type="button"
                        style={{ ...styles.button, ...(hasEdits && !saving ? {} : styles.disabled) }}
                        disabled={!hasEdits || saving}
                        onClick={cancel}
                      >
                        Отменить
                      </button>
                      <button
                        type="button"
                        title={hasEdits ? "Сначала сохраните или отмените изменения" : undefined}
                        style={{ ...styles.button, ...(canCopy ? {} : styles.disabled) }}
                        disabled={!canCopy}
                        onClick={copyFromFact}
                      >
                        Копировать факт прошлого года
                      </button>
                    </ToolbarGroup>
                  ),
                  <ToolbarGroup key="comments" caption="Комментарии">
                    <button
                      type="button"
                      title={
                        canOpenSelectedComment
                          ? "Комментарии выбранной ячейки"
                          : "Выберите ячейку в статусе «В работе» или «На согласовании»"
                      }
                      style={{ ...styles.button, ...(canOpenSelectedComment ? {} : styles.disabled) }}
                      disabled={!canOpenSelectedComment}
                      onClick={() => setOpenComment(selectedComment)}
                    >
                      Комментарий
                    </button>
                  </ToolbarGroup>,
                  (canWrite || canApprove) && (
                    <ToolbarGroup key="statuses" caption="Статусы">
                      <select
                        style={styles.select}
                        value={statusCategory}
                        onChange={e => setStatusCategory(e.target.value as Category)}
                        disabled={saving}
                        title="Категория, статус которой меняют кнопки"
                      >
                        <option value="plan">{CATEGORY_LABEL.plan}</option>
                        <option value="adjustment">{CATEGORY_LABEL.adjustment}</option>
                      </select>
                      {canWrite && periodButton("Отправить на согласование", submitPeriods, submit)}
                      {canApprove && periodButton("Согласовать", decidePeriods, approve)}
                      {canApprove && periodButton("Отклонить", decidePeriods, reject)}
                      {canApprove && periodButton("В работу", reopenPeriods, reopen)}
                    </ToolbarGroup>
                  ),
                  canClose && (
                    <ToolbarGroup key="periods" caption="Периоды">
                      {periodButton("Открыть", openPeriods, open)}
                      {periodButton("Закрыть", closePeriods, close)}
                    </ToolbarGroup>
                  ),
                ]
                  // Groups the user has rights for, separated by vertical lines
                  .filter(Boolean)
                  .map((group, i) => (
                    <React.Fragment key={i}>
                      {i > 0 && <span style={styles.divider} aria-hidden="true" />}
                      {group}
                    </React.Fragment>
                  ))}
              </div>
            </div>
            {/* Messages on their own line under the buttons, so long ones do not squeeze them */}
            {(changes.length > 0 || hasInvalid || message || error) && (
              <div style={styles.messages}>
                {changes.length > 0 && <span>Изменено ячеек: {changes.length}</span>}
                {hasInvalid && <span style={{ color: "#c62828" }}>Есть некорректные значения</span>}
                {message && <span style={{ color: "#389e0d" }}>{message}</span>}
                {error && <span style={{ color: "#c62828" }}>Ошибка: {error}</span>}
              </div>
            )}
          </>
        )}
      </div>
      <main style={styles.main}>
        {loading && <p>Загрузка…</p>}
        {!loading && (
          <>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Подразделение</th>
                  <th style={styles.th}>Период</th>
                  <th style={styles.th}>Статья</th>
                  <th style={{ ...styles.th, ...styles.num }}>Факт пр. года, ₽</th>
                  <th style={{ ...styles.th, ...styles.num }}>План, ₽</th>
                  <th style={{ ...styles.th, ...styles.num }}>Корректировка, ₽</th>
                  <th style={{ ...styles.th, ...styles.num }}>План+корр., ₽</th>
                  <th style={styles.th}>Статус плана</th>
                  <th style={styles.th}>Статус корр.</th>
                  <th style={styles.th}>Примечание</th>
                </tr>
              </thead>
              <tbody>
                {rows.length > 0 && nodeRow(ORG_NODE, ORG_NAME, 0, rows)}
                {!collapsed.has(ORG_NODE) &&
                  departments.map(department => {
                    const departmentRows = rows.filter(r => r.department === department);
                    return (
                      <React.Fragment key={department}>
                        {nodeRow(department, department, 1, departmentRows)}
                        {!collapsed.has(department) && departmentRows.map(dataRow)}
                      </React.Fragment>
                    );
                  })}
                {rows.length === 0 && (
                  <tr>
                    <td style={{ ...styles.td, color: "#8c8c8c", padding: "16px" }} colSpan={10}>
                      Нет данных плана и факта прошлого года за выбранные периоды.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </>
        )}
      </main>
    </div>
  );
};

/** Expand / collapse chevron of a hierarchy node */
const Chevron = ({ expanded }: { expanded: boolean }) => (
  <svg
    style={{ ...styles.chevron, transform: expanded ? "rotate(90deg)" : undefined }}
    width="12"
    height="12"
    viewBox="0 0 12 12"
    aria-hidden="true"
  >
    <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export default PlanningPage;
