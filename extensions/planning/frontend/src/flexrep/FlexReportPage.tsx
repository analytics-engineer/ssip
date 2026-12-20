import React from "react";
import { PageHeader, layoutStyles } from "../shared/layout";

const FlexReportPage: React.FC = () => (
  <div style={layoutStyles.page}>
    <PageHeader title="Гибкий отчет" />
    <div style={layoutStyles.subheader}>{/* фильтры и кнопки */}</div>
    <main style={layoutStyles.main}>
      {/* отчёт */}
      <h3>В разработке</h3>
    </main>
  </div>
);

export default FlexReportPage;
