import Link from "next/link";
import { money } from "@/lib/demo-data";
import type { getDashboardSales } from "@/lib/dashboard-sales";

const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const dateRange = (from: string, to: string) => {
  const format = (day: string) => day.split("-").reverse().join("/");
  return from === to ? format(from) : `${format(from)} – ${format(to)}`;
};

export function DashboardSales({ sales, days, query }: {
  sales: Awaited<ReturnType<typeof getDashboardSales>>;
  days: number;
  query: Record<string, string>;
}) {
  const max = Math.max(1, ...sales.points.map(point => Math.max(point.current, point.previous)));
  const change = sales.previousTotal ? (sales.total / sales.previousTotal - 1) * 100 : null;
  const current = dateRange(sales.period.from, sales.period.to);
  const previous = dateRange(sales.period.previousFrom, sales.period.previousTo);
  const curve = (series: "current" | "previous") => sales.points.map((point, index) => {
    const step = 600 / Math.max(1, sales.points.length - 1);
    const x = index * step;
    const y = 156 - 150 * point[series] / max;
    if (!index) return `M 0 ${y}`;
    const before = 156 - 150 * sales.points[index - 1][series] / max;
    return `C ${x - step / 2} ${before}, ${x - step / 2} ${y}, ${x} ${y}`;
  }).join(" ");
  const currentPath = curve("current");
  return <section id="dashboard-sales" className="dashboard-sales">
    <div className="dashboard-sales-filters" aria-label="Kỳ doanh số">
      {[[1, "Hôm nay"], [7, "7 ngày"], [30, "30 ngày"]].map(([length, label]) =>
        <Link key={length} className={days === length ? "primary-button" : "secondary-button"}
          aria-current={days === length ? "true" : undefined}
          href={`/?${new URLSearchParams({ ...query, salesDays: String(length) })}#dashboard-sales`}>{label}</Link>)}
    </div>
    <div className="dashboard-workload-panels-inner">
      <section className="panel dashboard-sales-card">
        <h2>Doanh số</h2>
        <p className="dashboard-sales-value">{money.format(sales.total)}</p>
        <p>{change === null ? "Kỳ trước chưa có doanh số" : `${change > 0 ? "+" : ""}${number.format(change)}% so với kỳ trước`}</p>
        <figure className="dashboard-sales-figure">
          <svg className="dashboard-sales-chart" viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">
            <path className="dashboard-sales-area" d={`${currentPath} L 600 156 L 0 156 Z`} />
            <path className="dashboard-sales-previous" d={curve("previous")} vectorEffect="non-scaling-stroke" />
            <path className="dashboard-sales-current" d={currentPath} vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="dashboard-sales-axis" aria-hidden="true">
            {sales.points.filter((_, index) => index === 0 || index === sales.points.length - 1 || index % Math.ceil(sales.points.length / 5) === 0)
              .map(point => <span key={point.label}>{point.label}</span>)}
          </div>
          <figcaption><span>{current}</span><span>{previous}</span></figcaption>
        </figure>
        {sales.missingHours > 0 && <p>{sales.missingHours} đơn thiếu giờ tạo. Doanh số các đơn này vẫn nằm trong tổng.</p>}
        <details><summary>Xem số liệu biểu đồ</summary>
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">Mốc</th><th scope="col">{current}</th><th scope="col">{previous}</th></tr></thead>
            <tbody>{sales.points.map(point => <tr key={point.label}><th scope="row">{point.label}</th><td>{money.format(point.current)}</td><td>{money.format(point.previous)}</td></tr>)}</tbody>
          </table></div>
        </details>
        <dl className="dashboard-sales-counts"><div><dt>Đơn mua</dt><dd>{number.format(sales.orderCount)}</dd></div>
          <div><dt>Số lượng bán</dt><dd>{number.format(sales.units)}</dd></div></dl>
      </section>
      <section className="panel dashboard-sales-card">
        <h2>Sản phẩm bán chạy</h2>
        <p>{current} · Xếp theo số lượng bán</p>
        {sales.top.length ? <ol className="dashboard-top-products">
          {sales.top.map(product => <li key={product.sku || product.name}>
            <div><strong>{product.name}</strong>{product.sku && <small>{product.sku}</small>}</div>
            <b>{number.format(product.quantity)}</b>
            <span aria-hidden="true" style={{ width: `${100 * product.quantity / sales.top[0].quantity}%` }} />
          </li>)}
        </ol> : <p>Chưa có sản phẩm bán trong kỳ.</p>}
      </section>
    </div>
  </section>;
}
