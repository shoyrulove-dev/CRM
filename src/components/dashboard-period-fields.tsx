"use client";

import { useState } from "react";

export function DashboardPeriodFields({ from, to }: { from: string; to: string }) {
  const [period, setPeriod] = useState("range");
  return <>
    <label>Kỳ lọc<select name="period" value={period} onChange={event => setPeriod(event.target.value)}>
      <option value="range">Khoảng ngày</option>
      <option value="month">Theo tháng</option>
      <option value="year">Theo năm</option>
    </select></label>
    {period === "range" && <>
      <label>Từ ngày<input type="date" name="from" defaultValue={from} required /></label>
      <label>Đến ngày<input type="date" name="to" defaultValue={to} required /></label>
    </>}
    {period === "month" && <label>Tháng<input type="month" name="month" defaultValue={from.slice(0, 7)} required /></label>}
    {period === "year" && <label>Năm<input type="number" name="year" min="2000" max="2099" defaultValue={from.slice(0, 4)} required /></label>}
  </>;
}
