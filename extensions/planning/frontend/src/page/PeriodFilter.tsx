import React, { useEffect, useRef, useState } from "react";

type Props = {
  /** All available periods, "YYYY-MM-DD" */
  periods: string[];
  /** Checked periods; empty = all periods */
  selected: string[];
  onChange: (next: string[]) => void;
  format: (period: string) => string;
  disabled?: boolean;
};

const styles: Record<string, React.CSSProperties> = {
  root: { position: "relative", display: "inline-block" },
  button: {
    minWidth: 220, padding: "5px 28px 5px 10px", fontSize: 14, textAlign: "left", borderRadius: 4,
    border: "1px solid #d9d9d9", background: "#fff", cursor: "pointer", position: "relative",
  },
  arrow: { position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", fontSize: 10, color: "#8c8c8c" },
  list: {
    position: "absolute", zIndex: 10, top: "calc(100% + 4px)", left: 0, minWidth: "100%", maxHeight: 320, overflowY: "auto",
    margin: 0, padding: "4px 0", listStyle: "none", background: "#fff", border: "1px solid #d9d9d9", borderRadius: 4,
    boxShadow: "0 6px 16px rgba(0,0,0,0.08)",
  },
  item: { display: "flex", alignItems: "center", gap: 8, padding: "6px 12px", cursor: "pointer", whiteSpace: "nowrap" },
  divider: { height: 1, margin: "4px 0", background: "#f0f0f0" },
};

const PeriodFilter: React.FC<Props> = ({ periods, selected, onChange, format, disabled }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Close on a click outside the filter
  useEffect(() => {
    if (!open) return undefined;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [open]);

  const toggle = (period: string) =>
    onChange(selected.includes(period) ? selected.filter(p => p !== period) : [...selected, period].sort());

  const label =
    selected.length === 0
      ? "Все периоды"
      : selected.length <= 2
        ? selected.map(format).join(", ")
        : `Выбрано периодов: ${selected.length}`;

  return (
    <div style={styles.root} ref={rootRef}>
      <button
        type="button"
        style={{ ...styles.button, ...(disabled ? { opacity: 0.5, cursor: "default" } : {}) }}
        onClick={() => setOpen(o => !o)}
        disabled={disabled}
      >
        {label}
        <span style={styles.arrow}>▼</span>
      </button>
      {open && (
        <ul style={styles.list}>
          <li>
            <label style={styles.item}>
              <input type="checkbox" checked={selected.length === 0} onChange={() => onChange([])} />
              Все периоды
            </label>
          </li>
          <li style={styles.divider} />
          {periods.map(p => (
            <li key={p}>
              <label style={styles.item}>
                <input type="checkbox" checked={selected.includes(p)} onChange={() => toggle(p)} />
                {format(p)}
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default PeriodFilter;
