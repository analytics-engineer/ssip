import React, { useEffect, useRef, useState } from "react";

/** One comment of a cell or a row thread; value = formatted value of the cell when commented */
export type CellComment = { author: string; at: Date; text: string; value: string | null };

const time = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" });

const styles: Record<string, React.CSSProperties> = {
  // Corner triangle of a cell with comments, as in SAC
  marker: {
    position: "absolute", top: 0, right: 0, width: 0, height: 0, padding: 0, border: "none", cursor: "pointer",
    borderTop: "9px solid #0A6ED1", borderLeft: "9px solid transparent", background: "none",
  },
  // Hit area of the marker is larger than the triangle
  markerHit: { position: "absolute", top: 0, right: 0, width: 16, height: 16, padding: 0, border: "none", background: "none", cursor: "pointer" },
  popover: {
    position: "absolute", top: "100%", right: 0, zIndex: 10, width: 320, marginTop: 2, padding: 12,
    background: "#fff", border: "1px solid #D9E2EA", borderRadius: 4, boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
    textAlign: "left", fontWeight: 400, whiteSpace: "normal", cursor: "default",
  },
  header: { display: "flex", justifyContent: "flex-end", marginBottom: 4 },
  close: { padding: 0, border: "none", background: "none", fontSize: 16, lineHeight: 1, color: "#6A6D70", cursor: "pointer" },
  list: { maxHeight: 200, overflowY: "auto", marginBottom: 8 },
  item: { padding: "6px 0", borderBottom: "1px solid #f0f0f0", fontSize: 13 },
  meta: { color: "#6A6D70", fontSize: 12, marginBottom: 2 },
  empty: { color: "#8c8c8c", fontSize: 13, marginBottom: 8 },
  textarea: {
    width: "100%", boxSizing: "border-box", minHeight: 56, padding: "4px 8px", fontSize: 13, fontFamily: "inherit",
    border: "1px solid #d9d9d9", borderRadius: 4, resize: "vertical",
  },
  actions: { display: "flex", justifyContent: "flex-end", marginTop: 8 },
  add: { padding: "4px 12px", fontSize: 13, borderRadius: 4, border: "1px solid #0A6ED1", background: "#0A6ED1", color: "#fff", cursor: "pointer" },
};

/**
 * Table cell with a comment thread, as data point comments in SAC: a click selects the cell, the
 * toolbar button "Комментарий" opens a popover with the thread of the selected cell; a cell with
 * comments shows a corner marker that opens the popover too
 */
const CommentCell: React.FC<{
  style: React.CSSProperties;
  comments: CellComment[];
  /** Saves a comment; resolves to true when saved */
  onAdd: (text: string) => Promise<boolean>;
  /** New comments allowed; otherwise the popover only shows the thread */
  canAdd: boolean;
  onSelect: () => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  children: React.ReactNode;
}> = ({ style, comments, onAdd, canAdd, onSelect, open, setOpen, children }) => {
  const [text, setText] = useState("");
  // Comment being saved: the button is blocked, the text stays until the save succeeds
  const [adding, setAdding] = useState(false);
  const ref = useRef<HTMLTableCellElement>(null);

  // Close on a click outside the cell or on Escape
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => ref.current?.contains(e.target as Node) || setOpen(false);
    const onKeyDown = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, setOpen]);

  const canSend = text.trim() !== "" && !adding;
  const add = async () => {
    if (!canSend) return;
    setAdding(true);
    const saved = await onAdd(text.trim());
    setAdding(false);
    if (saved) setText("");
  };

  const hasComments = comments.length > 0;
  return (
    // tabIndex -1: a click selects also a cell without an input (row label), Tab skips it
    <td
      ref={ref}
      tabIndex={-1}
      onFocus={onSelect}
      style={{ ...style, position: "relative", outline: "none" }}
    >
      {children}
      {hasComments && (
        <button type="button" style={styles.markerHit} onClick={() => setOpen(!open)} title="Комментарии" aria-label="Комментарии">
          <span style={styles.marker} />
        </button>
      )}
      {open && (
        <div style={styles.popover} role="dialog" aria-label="Комментарии">
          <div style={styles.header}>
            <button type="button" style={styles.close} onClick={() => setOpen(false)} aria-label="Закрыть">×</button>
          </div>
          {hasComments ? (
            <div style={styles.list}>
              {comments.map((c, i) => (
                <div key={i} style={styles.item}>
                  <div style={styles.meta}>@{c.author} · {time.format(c.at)}{c.value !== null && ` · ${c.value}`}</div>
                  <div style={{ whiteSpace: "pre-wrap" }}>{c.text}</div>
                </div>
              ))}
            </div>
          ) : (
            <div style={styles.empty}>Комментариев нет</div>
          )}
          {canAdd && (
            <>
              <textarea
                style={styles.textarea}
                placeholder="Новый комментарий"
                maxLength={1000}
                value={text}
                onChange={e => setText(e.target.value)}
                onKeyDown={e => e.key === "Enter" && e.ctrlKey && add()}
                autoFocus
              />
              <div style={styles.actions}>
                <button
                  type="button"
                  style={{ ...styles.add, ...(canSend ? {} : { opacity: 0.5, cursor: "default" }) }}
                  disabled={!canSend}
                  onClick={add}
                  title="Ctrl+Enter"
                >
                  Добавить
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </td>
  );
};

export default CommentCell;
