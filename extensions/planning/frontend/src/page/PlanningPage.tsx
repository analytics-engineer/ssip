import React, { useEffect, useState } from "react";
import PeriodFilter from "./PeriodFilter";

/** draft ("В работе") -> approved ("Согласовано") -> closed ("Закрыто", final) */
type PeriodStatus = "draft" | "approved" | "closed";

const STATUS_LABEL: Record<PeriodStatus, string> = {
  draft: "В работе",
  approved: "Согласовано",
  closed: "Закрыто",
};

// Status badges: light background + softer text (green and blue are toned down)
const STATUS_COLORS: Record<PeriodStatus, React.CSSProperties> = {
  draft: { background: "#DBEAFE", color: "#2563EB" },
  approved: { background: "#DCFCE7", color: "#16A34A" },
  closed: { background: "#E5E7EB", color: "#374151" },
};

type PlanRow = {
  period: string;
  department: string;
  cost_item: string;
  amount: number;
  updated_at: string | null;
  comment: string | null;
  status: PeriodStatus;
  /** Actuals of the same month one year earlier */
  fact_last_year: number | null;
};

// New value of a cell; the server computes delta = new - current and appends a record to the
// plan table (also when only the comment changed)
type Change = Pick<PlanRow, "period" | "department" | "cost_item" | "amount" | "comment">;

/** Comment as stored: trimmed, empty = null */
const normalizeComment = (text: string): string | null => text.trim() || null;

/** A cell is identified by its characteristics */
const keyOf = (r: Pick<PlanRow, "period" | "department" | "cost_item">) =>
  `${r.period}|${r.department}|${r.cost_item}`;

type PeriodInfo = Pick<PlanRow, "period" | "status">;

// Period checked in the filter when the page opens
const DEFAULT_PERIOD = "2027-01-01";

const API_URL = "/extensions/ssip/planning/plan";
const PERIODS_URL = "/extensions/ssip/planning/periods";
const APPROVE_URL = "/extensions/ssip/planning/approve";
const REOPEN_URL = "/extensions/ssip/planning/reopen";
const CLOSE_URL = "/extensions/ssip/planning/close";
const FACT_LAST_YEAR_URL = "/extensions/ssip/planning/fact-last-year";

const money = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const month = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });

// CSRF token rendered into the page by the backend (required by Superset for POST)
const csrfToken = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? "";

/** "1 200 000,50" -> 1200000.5; null if not a number */
const parseAmount = (text: string): number | null => {
  const normalized = text.replace(/[\s ]/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Number(normalized);
};

const styles: Record<string, React.CSSProperties> = {
  page: { fontFamily: "Inter, Helvetica, Arial, sans-serif", color: "#1f1f1f", background: "#fafafa", minHeight: "100vh" },
  header: { display: "flex", alignItems: "center", gap: 24, padding: "0 24px", height: 56, background: "#fff", borderBottom: "1px solid #e8e8e8" },
  back: { color: "#20a7c9", textDecoration: "none", fontSize: 14 },
  title: { margin: 0, fontSize: 18, fontWeight: 600 },
  main: { padding: 24 },
  toolbar: { display: "flex", alignItems: "center", gap: 12, marginBottom: 16, fontSize: 14 },
  button: { padding: "6px 16px", fontSize: 14, borderRadius: 4, border: "1px solid #d9d9d9", background: "#fff", cursor: "pointer" },
  primary: { background: "#20a7c9", borderColor: "#20a7c9", color: "#fff" },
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
  divider: { alignSelf: "stretch", width: 1, margin: "2px 4px", background: "#d9d9d9" },
  invalid: { background: "#fff1f0", borderColor: "#ff4d4f" },
};

const PlanningPage: React.FC = () => {
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [periods, setPeriods] = useState<PeriodInfo[]>([]);
  // Checked periods in the filter; empty = all periods
  const [selectedPeriods, setSelectedPeriods] = useState<string[]>([DEFAULT_PERIOD]);
  // Text typed into amount / comment cells, by cell key (only cells the user touched)
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [commentEdits, setCommentEdits] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  // Bumped to reload the rows from the server
  const [reloadTick, setReloadTick] = useState(0);

  const getJson = async (url: string) => {
    const res = await fetch(url, { credentials: "same-origin" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `Сервер ответил ${res.status}`);
    return data.result;
  };

  // Periods for the filter
  useEffect(() => {
    getJson(PERIODS_URL)
      .then(setPeriods)
      .catch(err => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  // Plan rows of the checked periods (or of all periods)
  const periodsKey = selectedPeriods.join(",");
  useEffect(() => {
    const query = new URLSearchParams(selectedPeriods.map(p => ["period", p])).toString();
    setLoading(true);
    setError("");
    getJson(query ? `${API_URL}?${query}` : API_URL)
      .then(setRows)
      .catch(err => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [periodsKey, reloadTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const hasEdits = Object.keys(edits).length > 0 || Object.keys(commentEdits).length > 0;

  const changePeriods = (next: string[]) => {
    if (hasEdits && !window.confirm("Есть несохранённые изменения. Сбросить их?")) return;
    setEdits({});
    setCommentEdits({});
    setMessage("");
    setSelectedPeriods(next);
  };

  const changes: Change[] = [];
  let hasInvalid = false;
  for (const row of rows) {
    const key = keyOf(row);
    if (!(key in edits) && !(key in commentEdits)) continue;
    const value = key in edits ? parseAmount(edits[key]) : row.amount;
    const comment = key in commentEdits ? normalizeComment(commentEdits[key]) : row.comment;
    if (value === null) hasInvalid = true;
    else if (value !== row.amount || comment !== row.comment)
      changes.push({ period: row.period, department: row.department, cost_item: row.cost_item, amount: value, comment });
  }

  const amountOf = (row: PlanRow) => {
    const key = keyOf(row);
    return key in edits ? parseAmount(edits[key]) ?? row.amount : row.amount;
  };
  const total = rows.reduce((sum, r) => sum + amountOf(r), 0);
  const factTotal = rows.reduce((sum, r) => sum + (r.fact_last_year ?? 0), 0);
  const canSave = changes.length > 0 && !hasInvalid && !saving;
  // Periods of the filter (checked ones, or all) with the given status
  const filterPeriods = (status: PeriodStatus) =>
    periods
      .filter(p => p.status === status && (selectedPeriods.length === 0 || selectedPeriods.includes(p.period)))
      .map(p => p.period);
  // In work, on the page (only periods with rows can be approved)
  const draftPeriods = Array.from(new Set(rows.filter(r => r.status === "draft").map(r => r.period))).sort();
  const canApprove = draftPeriods.length > 0 && !hasEdits && !saving;
  // Copy targets come from the filter (a new period has no plan rows yet)
  const copyPeriods = filterPeriods("draft");
  const canCopy = copyPeriods.length > 0 && !hasEdits && !saving;
  // Approved periods can be returned to work or closed
  const approvedPeriods = filterPeriods("approved");
  const canReopenOrClose = approvedPeriods.length > 0 && !hasEdits && !saving;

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
      setRows(prev => prev.map(r => byKey.get(keyOf(r)) ?? r));
      setEdits({});
      setCommentEdits({});
      setMessage(`Сохранено записей: ${data.deltas}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  /** Status change of periods: draft -> approved -> closed, approved -> draft */
  const changeStatus = async (url: string, list: string[], status: PeriodStatus, question: string, done: string) => {
    if (!window.confirm(`${question}: ${list.map(p => month.format(new Date(p))).join(", ")}?`)) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken },
        body: JSON.stringify({ periods: list }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || `Сервер ответил ${res.status}`);
      const changed = new Set<string>(data.result);
      setRows(prev => prev.map(r => (changed.has(r.period) ? { ...r, status } : r)));
      setPeriods(prev => prev.map(p => (changed.has(p.period) ? { ...p, status } : p)));
      setMessage(`${done}: ${changed.size}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const approve = () =>
    changeStatus(APPROVE_URL, draftPeriods, "approved",
      "Согласовать периоды (изменения в них будут запрещены)", "Согласовано периодов");
  const reopen = () =>
    changeStatus(REOPEN_URL, approvedPeriods, "draft",
      "Вернуть в работу периоды (изменения снова будут разрешены)", "Возвращено в работу периодов");
  const close = () =>
    changeStatus(CLOSE_URL, approvedPeriods, "closed",
      "Закрыть периоды? Вернуть их в работу будет нельзя. Периоды", "Закрыто периодов");

  // Puts last year's actuals into the cells as unsaved edits (nothing is written to the DB):
  // "Сохранить" saves them like manual input, "Отменить" discards them.
  const copyFromFact = async () => {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const query = new URLSearchParams(copyPeriods.map(p => ["period", p])).toString();
      const cells: Pick<PlanRow, "period" | "department" | "cost_item" | "amount">[] = await getJson(
        `${FACT_LAST_YEAR_URL}?${query}`,
      );
      if (!cells.length) throw new Error("Нет факта прошлого года за выбранные периоды");
      const known = new Set(rows.map(keyOf));
      // Cells without a plan row yet (e.g. a new period) get a row on the page with amount 0
      const added: PlanRow[] = cells
        .filter(c => !known.has(keyOf(c)))
        .map(c => ({ ...c, amount: 0, updated_at: null, comment: null, status: "draft", fact_last_year: c.amount }));
      if (added.length) {
        setRows(prev => [...prev, ...added].sort((a, b) => keyOf(a).localeCompare(keyOf(b), "ru")));
      }
      setEdits(prev => {
        const next = { ...prev };
        for (const c of cells) next[keyOf(c)] = money.format(c.amount);
        return next;
      });
      setMessage(`Подставлен факт прошлого года в ячеек: ${cells.length}. Проверьте и нажмите «Сохранить»`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    const hadAddedRows = rows.some(r => r.updated_at === null); // server rows always have updated_at
    setEdits({});
    setCommentEdits({});
    if (hadAddedRows) setReloadTick(t => t + 1); // drop rows added on the page by copying
    setError("");
    setMessage("");
  };

  return (
    <div style={styles.page}>
      <header style={styles.header}>
        <a href="/superset/welcome/" style={styles.back}>← Superset</a>
        <h1 style={styles.title}>Планирование</h1>
      </header>
      <main style={styles.main}>
        <div style={styles.toolbar}>
          <span>Период:</span>
          <PeriodFilter
            periods={periods.map(p => p.period)}
            selected={selectedPeriods}
            onChange={changePeriods}
            format={p => month.format(new Date(p))}
            disabled={saving}
          />
        </div>
        {loading && <p>Загрузка…</p>}
        {!loading && (
          <>
            <div style={styles.toolbar}>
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
              <span style={styles.divider} aria-hidden="true" />
              <button
                type="button"
                title={hasEdits ? "Сначала сохраните или отмените изменения" : undefined}
                style={{ ...styles.button, ...(canApprove ? {} : styles.disabled) }}
                disabled={!canApprove}
                onClick={approve}
              >
                Согласовать
              </button>
              <button
                type="button"
                style={{ ...styles.button, ...(canReopenOrClose ? {} : styles.disabled) }}
                disabled={!canReopenOrClose}
                onClick={reopen}
              >
                Вернуть в работу
              </button>
              <button
                type="button"
                style={{ ...styles.button, ...(canReopenOrClose ? {} : styles.disabled) }}
                disabled={!canReopenOrClose}
                onClick={close}
              >
                Закрыть
              </button>
              {changes.length > 0 && <span>Изменено ячеек: {changes.length}</span>}
              {hasInvalid && <span style={{ color: "#c62828" }}>Есть некорректные значения</span>}
              {message && <span style={{ color: "#389e0d" }}>{message}</span>}
              {error && <span style={{ color: "#c62828" }}>Ошибка: {error}</span>}
            </div>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Период</th>
                  <th style={styles.th}>Подразделение</th>
                  <th style={styles.th}>Статья</th>
                  <th style={{ ...styles.th, ...styles.num }}>Факт пр. года, ₽</th>
                  <th style={{ ...styles.th, ...styles.num }}>Сумма, ₽</th>
                  <th style={styles.th}>Статус</th>
                  <th style={styles.th}>Комментарий</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const key = keyOf(r);
                  const edited = key in edits;
                  const value = edited ? parseAmount(edits[key]) : r.amount;
                  const isLocked = r.status !== "draft"; // approved or closed: read-only
                  const inputStyle = {
                    ...styles.input,
                    ...(isLocked ? styles.readOnly : {}),
                    ...(value === null ? styles.invalid : value !== r.amount ? styles.changed : {}),
                  };
                  const commentEdited = key in commentEdits;
                  const commentStyle = {
                    ...styles.comment,
                    ...(isLocked ? styles.readOnly : {}),
                    ...(commentEdited && normalizeComment(commentEdits[key]) !== r.comment ? styles.changed : {}),
                  };
                  return (
                    <tr key={key}>
                      <td style={styles.td}>{month.format(new Date(r.period))}</td>
                      <td style={styles.td}>{r.department}</td>
                      <td style={styles.td}>{r.cost_item}</td>
                      <td style={{ ...styles.td, ...styles.num, color: "#595959" }}>
                        {r.fact_last_year === null ? "—" : money.format(r.fact_last_year)}
                      </td>
                      <td style={{ ...styles.td, ...styles.num }}>
                        <input
                          style={inputStyle}
                          inputMode="decimal"
                          value={edited ? edits[key] : money.format(r.amount)}
                          onChange={e => setEdits(prev => ({ ...prev, [key]: e.target.value }))}
                          onKeyDown={e => e.key === "Enter" && canSave && save()}
                          readOnly={isLocked}
                          disabled={saving}
                        />
                      </td>
                      <td style={styles.td}>
                        <span style={{ ...styles.statusBadge, ...STATUS_COLORS[r.status] }}>{STATUS_LABEL[r.status]}</span>
                      </td>
                      <td style={styles.td}>
                        <input
                          style={commentStyle}
                          maxLength={1000}
                          value={commentEdited ? commentEdits[key] : r.comment ?? ""}
                          onChange={e => setCommentEdits(prev => ({ ...prev, [key]: e.target.value }))}
                          onKeyDown={e => e.key === "Enter" && canSave && save()}
                          title={r.comment ?? undefined}
                          readOnly={isLocked}
                          disabled={saving}
                        />
                      </td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr>
                    <td style={{ ...styles.td, color: "#8c8c8c", padding: "16px" }} colSpan={7}>
                      Нет данных плана и факта прошлого года за выбранные периоды.
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr>
                  <td style={{ ...styles.td, fontWeight: 600 }} colSpan={3}>Итого</td>
                  <td style={{ ...styles.td, ...styles.num, fontWeight: 600, color: "#595959" }}>{money.format(factTotal)}</td>
                  <td style={{ ...styles.td, ...styles.num, fontWeight: 600, paddingRight: 25 }}>{money.format(total)}</td>
                  <td style={styles.td} />
                  <td style={styles.td} />
                </tr>
              </tfoot>
            </table>
          </>
        )}
      </main>
    </div>
  );
};

export default PlanningPage;
