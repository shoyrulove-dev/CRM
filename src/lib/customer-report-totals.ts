import type { CustomerReportView } from "./customer-report-metrics";

const additiveColumns: Record<CustomerReportView, readonly number[]> = {
  "care-days": [1, 2, 3],
  "product-buyers": [],
  "product-history": [4],
  "sku-cycle": [3, 9, 13],
  "sales-ltv12": [2, 3, 4, 5],
  "sales-attribution": [9],
  "sales-care-summary": [2, 3, 4, 5],
  "sales-retention": [1],
  "sales-rfm": [4, 5],
  "sales-review": [2, 3, 8, 9, 10, 11, 12],
  "sales-orders": [7, 13],
};

export function customerReportTotal(view: CustomerReportView, rows: (string | number)[][], width: number) {
  const total: (string | number)[] = Array(width).fill("");
  total[0] = "T\u1ed5ng c\u1ed9ng";
  const totalRows = view === "sales-review"
    ? rows.filter(row => row[1] === "Tổng toàn đội" || row[1] === "Tổng theo bộ lọc") : rows;
  const sum = (index: number) => totalRows.reduce((value, row) => value + (Number(row[index]) || 0), 0);
  for (const column of additiveColumns[view]) {
    if (column < width) total[column] = sum(column);
  }
  if (view === "product-buyers") total[2] = rows.reduce((value, row) => value + Number(row[2]) * Number(row[3]), 0);
  if (view === "sales-care-summary" && Number(total[2])) total[6] = Math.round(Number(total[5]) / Number(total[2]));
  if (view === "sales-ltv12" && Number(total[2])) total[6] = Math.round(Number(total[5]) / Number(total[2]));
  return total;
}
