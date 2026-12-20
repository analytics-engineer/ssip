import React from "react";

/** Page frame shared by the pages of the extension */
export const layoutStyles: Record<"page" | "subheader" | "main", React.CSSProperties> = {
  // Colors close to SAP Analytics Cloud: dark blue top bar, light grey-blue header band, blue accent
  page: { fontFamily: "Inter, Helvetica, Arial, sans-serif", color: "#32363A", background: "#F7F7F7", minHeight: "100vh" },
  // Filters and action bar
  subheader: { minHeight: 32, padding: "12px 24px", background: "#EFF4F9", borderBottom: "1px solid #D9E2EA" },
  main: { padding: 24 },
};

const styles: Record<string, React.CSSProperties> = {
  header: { display: "flex", alignItems: "center", gap: 24, padding: "0 24px", height: 48, background: "#354A5F", color: "#fff" },
  back: { color: "#D1E8FF", textDecoration: "none", fontSize: 14 },
  title: { margin: 0, fontSize: 16, fontWeight: 600 },
};

/** Top bar: link back to Superset and the page title */
export const PageHeader: React.FC<{ title: string }> = ({ title }) => (
  <header style={styles.header}>
    <a href="/superset/welcome/" style={styles.back}>← Superset</a>
    <h1 style={styles.title}>{title}</h1>
  </header>
);
