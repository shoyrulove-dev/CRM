import { money } from "@/lib/demo-data";
import type { getDashboardSales } from "@/lib/dashboard-sales";

const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const dateRange = (from: string, to: string) => {
  const format = (day: string) => day.split("-").reverse().join("/");
  return from === to ? format(from) : `${format(from)} – ${format(to)}`;
};

export function DashboardSales({ sales }: {
  sales: Awaited<ReturnType<typeof getDashboardSales>>;
}) {
  const rawStep = Math.max(1, ...sales.points.map(point => point.total)) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = Math.max(1, Math.ceil(rawStep / magnitude) * magnitude);
  const max = 4 * step;
  const ticks = Array.from({ length: 5 }, (_, index) => max - index * step);
  const axisValue = (value: number) => value >= 1e9 ? `${number.format(value / 1e9)} tỷ`
    : value >= 1e6 ? `${number.format(value / 1e6)} tr` : value >= 1000 ? `${number.format(value / 1000)} nghìn` : number.format(value);
  const current = dateRange(sales.period.from, sales.period.to);
  const single = sales.points.length === 1;
  const yAt = (value: number) => 151 - 141 * value / max;
  const curve = (series: "total" | "repeat") => sales.points.map((point, index) => {
    const step = 600 / (sales.points.length - 1);
    const x = index * step;
    const y = yAt(point[series]);
    if (!index) return `M 0 ${y}`;
    const before = yAt(sales.points[index - 1][series]);
    return `C ${x - step / 2} ${before}, ${x - step / 2} ${y}, ${x} ${y}`;
  }).join(" ");
  const currentPath = single ? "" : curve("total");
  return <section id="dashboard-sales" className="dashboard-sales">
    <div className="dashboard-workload-panels-inner">
      <section className="panel dashboard-sales-card">
        <h2>Doanh số</h2>
        <p>{current}{sales.bucketSize > 1 ? ` · Mỗi điểm tối đa ${sales.bucketSize} ngày` : ""}</p>
        <dl className="dashboard-sales-counts"><div><dt>Doanh số tổng</dt><dd>{money.format(sales.total)}</dd></div>
          <div><dt>Doanh số mua lại</dt><dd>{money.format(sales.repeatTotal)}</dd></div></dl>
        <figure className="dashboard-sales-figure">
          <div className="dashboard-sales-plot">
          <div className="dashboard-sales-y-axis" aria-label="Trục doanh số, đơn vị đồng">
            {ticks.map(value => <span key={value} style={{ top: `${yAt(value) / 160 * 100}%` }}>{axisValue(value)} đ</span>)}
          </div>
          <svg className="dashboard-sales-chart" viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">
            {ticks.map(value => <line key={value} x1="0" x2="600" y1={yAt(value)} y2={yAt(value)} className="dashboard-sales-gridline" vectorEffect="non-scaling-stroke" />)}
            {single ? <>
              <circle cx="300" cy={yAt(sales.points[0].total)} r="6" fill="#9a7018" />
              <circle cx="300" cy={yAt(sales.points[0].repeat)} r="3.5" fill="#5c8d84" />
            </> : <>
              <path className="dashboard-sales-area" d={`${currentPath} L 600 151 L 0 151 Z`} />
              <path className="dashboard-sales-current" d={currentPath} vectorEffect="non-scaling-stroke" />
              <path className="dashboard-sales-repeat" d={curve("repeat")} vectorEffect="non-scaling-stroke" />
            </>}
          </svg>
          <div className="dashboard-sales-axis" aria-hidden="true" style={single ? { justifyContent: "center" } : undefined}>
            {sales.points.map((point, index) => index === 0 || index === sales.points.length - 1 || index % Math.ceil(sales.points.length / 5) === 0
              ? <span key={point.label}>{point.label}</span> : null)}
          </div>
          </div>
          <figcaption><span>Doanh số tổng</span><span>Doanh số mua lại</span></figcaption>
        </figure>
        <details><summary>Xem số liệu biểu đồ</summary>
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">{sales.bucketSize > 1 ? "Từ ngày" : "Ngày"}</th><th scope="col">Doanh số tổng</th><th scope="col">Doanh số mua lại</th></tr></thead>
            <tbody>{sales.points.map(point => <tr key={point.label}><th scope="row">{point.label}</th><td>{money.format(point.total)}</td><td>{money.format(point.repeat)}</td></tr>)}</tbody>
          </table></div>
        </details>
        <dl className="dashboard-sales-counts"><div><dt>Đơn mua</dt><dd>{number.format(sales.orderCount)}</dd></div>
          <div><dt>Số lượng bán</dt><dd>{number.format(sales.units)}</dd></div></dl>
      </section>
      <section className="panel dashboard-sales-card">
        <h2>Sản phẩm mua lại nhiều nhất</h2>
        <p>{current} · Xếp theo doanh số mua lại cùng SKU</p>
        {sales.top.length ? <ol className="dashboard-top-products">
          {sales.top.map(product => <li key={product.sku || product.name}>
            <div><strong>{product.name}</strong>{product.sku && <small>{product.sku}</small>}</div>
            <b>{money.format(product.revenue)}</b>
            <span aria-hidden="true" style={{ width: `${100 * product.revenue / sales.top[0].revenue}%` }} />
          </li>)}
        </ol> : <p>Chưa ghi nhận doanh số mua lại cùng SKU trong kỳ.</p>}
      </section>
    </div>
  </section>;
}
