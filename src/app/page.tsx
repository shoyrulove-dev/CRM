import Link from "next/link";
import {
  ArrowRight,
  CalendarCheck2,
  ChevronDown,
  ChevronUp,
  CircleDollarSign,
  Headphones,
  PhoneCall,
  ShoppingBag,
  Target,
  UsersRound,
} from "lucide-react";
import { money } from "@/lib/demo-data";
import { getDashboardCareWorkload, getDashboardData } from "@/lib/data-store";
import { canSeeAll, hasPermission, roleLabel } from "@/lib/session";
import { getCurrentUser } from "@/lib/current-user";
import { monthEnd, validDay } from "@/lib/month-range";
import { reportDay } from "@/lib/report-filters";
import { getDashboardSales } from "@/lib/dashboard-sales";
import { DashboardSales } from "@/components/dashboard-sales";
import { getCustomerReport } from "@/lib/customer-report-data";
import { Pagination, pageNumber } from "@/components/pagination";
export const dynamic = "force-dynamic";
const workloadSorts = {
  pendingInPeriod: "Chưa xử lý trong kỳ",
  customers: "Khách đang phụ trách",
  scheduled: "Nhiệm vụ",
  totalPending: "Tổng đang chờ",
  completion: "Tỷ lệ hoàn thành",
} as const;
const careOutcomeColumns = [
  ["contacted", "Liên hệ được"],
  ["repurchased", "Mua lại"],
  ["awaitingFeedback", "Chờ phản hồi"],
  ["promised", "Hẹn mua"],
  ["adverse", "Phản ứng bất thường"],
  ["unreachable", "Không liên hệ được"],
] as const;

export default async function Dashboard({ searchParams }: {
  searchParams: Promise<{ workload?: string; from?: string; to?: string; sort?: string; direction?: string; attribution?: string; attributionPage?: string; attributionStatus?: string; attributionEmployee?: string; salesDays?: string }>;
}) {
  const [user, params] = await Promise.all([getCurrentUser(), searchParams]);
  const today = reportDay(new Date().toISOString());
  const canViewCustomers = hasPermission(user, "customers") || hasPermission(user, "reports");
  const canViewCare = hasPermission(user, "care") || hasPermission(user, "reports");
  const canOpenCustomers = hasPermission(user, "customers");
  const canOpenReports = hasPermission(user, "reports");
  const showWorkload = Boolean(user && canViewCare && params.workload === "1");
  const from = params.from || params.to || today;
  const to = params.to || from;
  const validRange = validDay(from) && validDay(to) && from <= to;
  const showAttribution = Boolean(showWorkload && canOpenReports && params.attribution === "1" && validRange);
  const salesDays = params.salesDays === "7" ? 7 : params.salesDays === "30" ? 30 : 1;
  const salesFrom = new Date(Date.parse(today) - (salesDays - 1) * 86400000).toISOString().slice(0, 10);
  const [sourceData, workloadRows, attribution, sales] = await Promise.all([
    getDashboardData(user),
    showWorkload && user && validRange ? getDashboardCareWorkload(user, from, to) : [],
    showAttribution ? getCustomerReport("sales-attribution", { from, to, owner: "", customer: "", product: "", unit: "", includeUnattributed: true }, user) : null,
    user && canOpenReports && !user.mustChangePassword ? getDashboardSales(user, salesFrom, today) : null,
  ]);
  const employeeOptions = [...new Set([
    ...workloadRows.map(row => row.owner),
    ...(attribution?.attributionSummary?.staff.map(row => row.employee) ?? []),
  ])].filter(name => name && name !== "Chưa phân công").sort((a, b) => a.localeCompare(b, "vi"));
  const attributionEmployee = canSeeAll(user) && params.attributionEmployee && employeeOptions.includes(params.attributionEmployee)
    ? params.attributionEmployee : "";
  const attributionStatus = !attributionEmployee && (params.attributionStatus === "all" || params.attributionStatus === "unlinked")
    ? params.attributionStatus : "linked";
  const attributionRows = (attribution?.rows ?? []).filter(row => (!attributionEmployee || row[4] === attributionEmployee) && (attributionStatus === "all" ||
    row.at(-1) === (attributionStatus === "linked" ? "Đã gắn lượt chăm" : "Chưa gắn lượt chăm")));
  const duration = (attribution?.attributionSummary?.staff ?? [])
    .filter(row => !attributionEmployee || row.employee === attributionEmployee)
    .reduce((total, row) => ({ orders: total.orders + row.credited, days: total.days + row.creditedDays }), { orders: 0, days: 0 });
  const attributionSize = 15;
  const attributionPage = Math.min(pageNumber(params.attributionPage), Math.max(1, Math.ceil(attributionRows.length / attributionSize)));
  const sort = params.sort && Object.hasOwn(workloadSorts, params.sort) ? params.sort as keyof typeof workloadSorts : "pendingInPeriod";
  const ascending = params.direction === "asc";
  const workloadParams = { workload: "1", from, to, sort, direction: ascending ? "asc" : "desc" };
  const expandedParams = { ...workloadParams, ...(showAttribution ? { attribution: "1", attributionStatus, attributionEmployee } : {}) };
  const attributionHref = `/?${new URLSearchParams(showAttribution ? workloadParams : { ...workloadParams, attribution: "1" })}#care-attribution`;
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);
  const periods = [
    { label: "Hôm nay", start: today, end: today },
    { label: "Tháng này", start: `${month}-01`, end: monthEnd(month)! },
    { label: "Năm nay", start: `${year}-01-01`, end: `${year}-12-31` },
  ];
  const periodHref = (start: string, end: string) => `/?${new URLSearchParams({
    ...expandedParams, from: start, to: end,
  })}#care-workload`;
  const dateLabel = (day: string) => day.split("-").reverse().join("/");
  const value = (row: typeof workloadRows[number]) => sort === "completion" ? (row.scheduled ? row.completed / row.scheduled : -1) : row[sort];
  const workload = [...workloadRows].sort((a, b) => (ascending ? value(a) - value(b) : value(b) - value(a)) || a.owner.localeCompare(b.owner, "vi"));
  const countColumns = ["customers", "scheduled", "pendingInPeriod", "totalPending"] as const;
  const totalScheduled = workload.reduce((total, row) => total + row.scheduled, 0);
  const totalCompleted = workload.reduce((total, row) => total + row.completed, 0);
  const completionLabel = (completed: number, scheduled: number) => scheduled
    ? `${(100 * completed / scheduled).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}% (${completed}/${scheduled})`
    : "—";
  const sortHref = (column: keyof typeof workloadSorts) => `/?${new URLSearchParams({
    ...expandedParams, sort: column, direction: sort === column && !ascending ? "asc" : "desc",
  })}#care-workload`;
  const data = {
    customers: canViewCustomers ? sourceData.customers : [],
    orders: canViewCustomers ? sourceData.orders : [],
    activities: canViewCare ? sourceData.activities : [],
  };
  const activities = data.activities.filter((x) =>
      x.occurredAt.startsWith(month),
    ),
    orders = data.orders.filter((x) => x.orderDate.startsWith(month));
  const todayCount = canViewCare ? sourceData.todayCount : 0,
    openCount = canViewCare ? sourceData.openCount : 0;
  const contacted = activities.filter(
      (x) => x.contactStatus === "Liên lạc được",
    ).length,
    closed = activities.filter(
      (x) => x.result.includes("Mua lại") || x.result.includes("Hẹn mua"),
    ).length,
    revenue = orders
      .filter((x) => x.status === "Mua hàng")
      .reduce((s, x) => s + x.total, 0),
    repurchase = orders
      .filter((x) => x.purchaseType === "Mua lại" && x.status === "Mua hàng")
      .reduce((s, x) => s + x.total, 0);
  const contactRate = activities.length ? contacted / activities.length : 0,
    closeRate = activities.length ? closed / activities.length : 0;
  const stats =
    user?.role === "sales"
      ? [
          {
            label: "Khách hàng phụ trách",
            value: String(data.customers.length),
            note: "Hồ sơ đang được giao",
            icon: UsersRound,
            tone: "blue",
          },
          {
            label: "Đơn hàng trong tháng",
            value: String(orders.length),
            note: money.format(revenue),
            icon: ShoppingBag,
            tone: "violet",
          },
          {
            label: "Khách mua lại",
            value: String(
              orders.filter((x) => x.purchaseType === "Mua lại").length,
            ),
            note: money.format(repurchase),
            icon: CircleDollarSign,
            tone: "green",
          },
          {
            label: "Cần làm hôm nay",
            value: String(todayCount),
            note: `${openCount} lịch đang chờ`,
            icon: CalendarCheck2,
            tone: "orange",
          },
        ]
      : [
          {
            label:
              user && ["admin", "super_admin"].includes(user.role)
                ? "Tổng khách hàng"
                : "Khách hàng phụ trách",
            value: String(data.customers.length),
            note: "Hồ sơ đang theo dõi",
            icon: UsersRound,
            tone: "blue",
          },
          {
            label: "Cần làm hôm nay",
            value: String(todayCount),
            note: `${openCount} lịch đang chờ`,
            icon: CalendarCheck2,
            tone: "orange",
          },
          {
            label: "Tỷ lệ liên lạc",
            value: `${(contactRate * 100).toFixed(1)}%`,
            note: `${contacted}/${activities.length} lượt trong tháng`,
            icon: PhoneCall,
            tone: "green",
          },
          {
            label: "Tỷ lệ có kết quả",
            value: `${(closeRate * 100).toFixed(1)}%`,
            note: `${closed} lượt mua lại / hẹn mua`,
            icon: Target,
            tone: "violet",
          },
        ];
  return (
    <>
      <section className="dashboard-welcome">
        <div>
          <p>
            {user ? roleLabel(user.role) : "Nichiei CRM"} ·{" "}
            {new Intl.DateTimeFormat("vi-VN", { dateStyle: "full", timeZone: "Asia/Bangkok" }).format(
              new Date(),
            )}
          </p>
          <h1>Tổng quan công việc</h1>
          <span>
            {todayCount ? `Có ${todayCount} lịch chăm sóc hôm nay.` : `Chào ${user?.name || "bạn"}, hôm nay chưa có lịch chăm sóc đến hạn.`}
          </span>
        </div>
        <div className="welcome-actions">
          {canOpenCustomers && (
            <Link className="secondary-button" href="/customers">
              Xem khách hàng
            </Link>
          )}
          {canViewCare && (
            <Link className="primary-button" href="/care">
              <CalendarCheck2 size={17} />
              Mở lịch chăm sóc
            </Link>
          )}
        </div>
      </section>
      <section className="stat-grid">
        {stats.map((s) => {
          const I = s.icon;
          return (
            <article className="stat-card" key={s.label}>
              <div className={`stat-icon ${s.tone}`}>
                <I size={20} />
              </div>
              <div className="stat-main">
                <span>{s.label}</span>
                {s.label === "Cần làm hôm nay" && canViewCare ? (
                  <strong><Link className="dashboard-workload-link" href={showWorkload ? "/#care-workload-toggle" : "/?workload=1#care-workload"}
                    id="care-workload-toggle"
                    title={showWorkload ? "Ẩn chi tiết" : "Xem chi tiết"}
                    aria-label={`Cần làm hôm nay: ${s.value} lịch. ${showWorkload ? "Ẩn chi tiết" : "Xem chi tiết theo nhân viên"}`}>
                    {s.value} {showWorkload ? <ChevronUp size={18} aria-hidden /> : <ChevronDown size={18} aria-hidden />}
                  </Link></strong>
                ) : <strong>{s.value}</strong>}
                <small>{s.note}</small>
              </div>
            </article>
          );
        })}
      </section>
      {showWorkload && (
        <section id="care-workload" className="panel dashboard-workload">
          <div className="panel-head">
            <div><h2>Công việc theo nhân viên</h2>
              {validRange && <p role="status">Đang xem <strong>{from === to ? dateLabel(from) : `${dateLabel(from)} – ${dateLabel(to)}`}</strong></p>}
              <p>Bộ lọc áp dụng cho nhiệm vụ, số chưa xử lý, tỷ lệ hoàn thành và kết quả chăm sóc trong kỳ.</p>
            </div>
            <Link href="/#care-workload-toggle" className="secondary-button dashboard-workload-collapse" title="Ẩn chi tiết" aria-label="Ẩn chi tiết">
              <ChevronUp size={18} aria-hidden />
            </Link>
          </div>
          <form key={`${from}/${to}`} action="/#care-workload" method="get" className="report-filter">
            <input type="hidden" name="workload" value="1" />
            <input type="hidden" name="sort" value={sort} />
            <input type="hidden" name="direction" value={ascending ? "asc" : "desc"} />
            {showAttribution && <input type="hidden" name="attribution" value="1" />}
            {showAttribution && <input type="hidden" name="attributionStatus" value={attributionStatus} />}
            {attributionEmployee && <input type="hidden" name="attributionEmployee" value={attributionEmployee} />}
            <label>Từ ngày<input type="date" name="from" defaultValue={from} /></label>
            <label>Đến ngày<input type="date" name="to" defaultValue={to} /></label>
            <button className="primary-button">Áp dụng</button>
            {periods.map(period => {
              const selected = from === period.start && to === period.end;
              return <Link key={period.label} className={selected ? "primary-button" : "secondary-button"}
                href={periodHref(period.start, period.end)} aria-current={selected ? "true" : undefined}>{period.label}</Link>;
            })}
          </form>
          {!validRange ? <p className="dashboard-empty" role="alert">Chọn ngày hợp lệ. Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.</p> : (
            <><div className="table-wrap"><table>
              <thead><tr><th>Nhân viên</th>{([...countColumns, "completion"] as const).map(column => (
                <th key={column} aria-sort={sort === column ? (ascending ? "ascending" : "descending") : undefined}>
                  <Link className="dashboard-workload-sort" href={sortHref(column)}>{workloadSorts[column]}{sort === column && <span aria-hidden>{ascending ? " ↑" : " ↓"}</span>}</Link>
                </th>
              ))}</tr></thead>
              <tbody>
                <tr className="dashboard-outcome-total">
                  <th scope="row">Tổng cộng</th>
                  {countColumns.map(column => <td key={column}>{workload.reduce((total, row) => total + row[column], 0).toLocaleString("vi-VN")}</td>)}
                  <td>{completionLabel(totalCompleted, totalScheduled)}</td>
                </tr>
                {workload.map(row => <tr key={row.owner}>
                  <td>{row.owner}</td>{countColumns.map(column => <td key={column}>{row[column].toLocaleString("vi-VN")}</td>)}
                  <td>{completionLabel(row.completed, row.scheduled)}</td>
                </tr>)}
                {!workload.length && <tr><td colSpan={6}>Chưa có lịch chăm sóc phù hợp.</td></tr>}
              </tbody>
            </table></div>
            <div className="panel-head">
              <div><h3>Kết quả chăm sóc trong kỳ</h3><p>Số liệu theo nhật ký liên hệ. Một lượt có thể đồng thời ghi nhận kết quả và phản ứng bất thường.</p></div>
            </div>
            <div className="table-wrap"><table>
              <thead><tr><th scope="col">Nhân viên</th>{careOutcomeColumns.map(([key, label]) => <th key={key} scope="col">{label}</th>)}</tr></thead>
              <tbody>
                <tr className="dashboard-outcome-total">
                  <th scope="row">Tổng cộng</th>
                  {careOutcomeColumns.map(([key]) => <td key={key}>{workload.reduce((total, row) => total + row[key], 0).toLocaleString("vi-VN")}</td>)}
                </tr>
                {workload.map(row => <tr key={row.owner}>
                  <td>{row.owner}</td>{careOutcomeColumns.map(([key]) => <td key={key}>{row[key].toLocaleString("vi-VN")}</td>)}
                </tr>)}
                {!workload.length && <tr><td colSpan={careOutcomeColumns.length + 1}>Chưa có nhật ký chăm sóc phù hợp.</td></tr>}
              </tbody>
            </table></div>
            {canOpenReports && <section id="care-attribution" className="dashboard-workload">
              <div className="panel-head">
                <h3>Thời gian từ chăm sóc đến mua</h3>
                <Link className="secondary-button dashboard-workload-collapse" href={attributionHref}
                  prefetch={false} scroll={false} title={showAttribution ? "Thu gọn báo cáo" : "Mở báo cáo"}
                  aria-label={showAttribution ? "Thu gọn báo cáo thời gian mua" : "Mở báo cáo thời gian mua"}
                  aria-expanded={showAttribution} aria-controls="care-attribution-content">
                  {showAttribution ? <ChevronUp size={18} aria-hidden /> : <ChevronDown size={18} aria-hidden />}
                </Link>
              </div>
              <div id="care-attribution-content" hidden={!showAttribution}>
                {attribution && <>
                  <p className="report-formula">Mỗi đơn mua được gắn với lượt liên lạc thành công gần nhất trong {attribution.attributionDays} ngày trước đơn.</p>
                  {canSeeAll(user) && <form action="/#care-attribution" method="get" className="report-filter">
                    {Object.entries({ ...workloadParams, attribution: "1" }).map(([key, value]) => (
                      <input key={key} type="hidden" name={key} value={value} />
                    ))}
                    <label>Nhân viên chăm sóc<select key={attributionEmployee} name="attributionEmployee" defaultValue={attributionEmployee}>
                      <option value="">Toàn đội</option>
                      {employeeOptions.map(name => <option key={name}>{name}</option>)}
                    </select></label>
                    <button type="submit" className="secondary-button">Lọc nhân viên</button>
                  </form>}
                  <div className="task-summary" aria-label="Thời gian mua trung bình">
                    <span>Trung bình {attributionEmployee || (canSeeAll(user) ? "toàn đội" : "của bạn")}</span>
                    <span><b>{duration.orders ? `${(duration.days / duration.orders).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} ngày` : "Chưa có dữ liệu"}</b></span>
                    <span>{duration.orders} đơn đã gắn lượt chăm</span>
                  </div>
                  {attribution.attributionSummary && <>
                    <div className="task-summary">
                      <span><b>{attribution.attributionSummary.totalOrders}</b> tổng đơn mua</span>
                      <span><b>{attribution.attributionSummary.linkedOrders}</b> đơn đã gắn lượt chăm</span>
                      <span><b>{attribution.attributionSummary.unlinkedOrders}</b> đơn chưa gắn</span>
                      <span><b>{attribution.attributionSummary.creditedEmployees}</b> nhân viên chăm có đơn</span>
                    </div>
                    {attribution.attributionSummary.staff.length > 0 && <div className="table-wrap"><table aria-label="Tổng hợp đơn theo nhân viên">
                      <thead><tr><th>Nhân viên</th><th>Đơn phụ trách</th><th>Trong đó đã gắn lượt chăm</th><th>Còn lại chưa gắn</th><th>Đơn từ lượt chăm của nhân viên</th></tr></thead>
                      <tbody>{attribution.attributionSummary.staff.map(row => <tr key={row.employee}>
                        <td>{row.employee}</td><td>{row.orders}</td><td>{row.linked}</td><td>{row.orders - row.linked}</td><td>{row.credited}</td>
                      </tr>)}</tbody>
                    </table></div>}
                  </>}
                  {!attributionEmployee && <div className="task-summary" aria-label="Lọc đơn mua">
                    {([{ status: "linked", label: "Đã gắn lượt chăm" }, { status: "unlinked", label: "Chưa gắn lượt chăm" }, { status: "all", label: "Tất cả đơn" }]).map(option => (
                      <Link key={option.status} className={attributionStatus === option.status ? "primary-button" : "secondary-button"}
                        aria-current={attributionStatus === option.status ? "true" : undefined}
                        href={`/?${new URLSearchParams({ ...expandedParams, attributionStatus: option.status })}#care-attribution`}>{option.label}</Link>
                    ))}
                  </div>}
                  <div className="table-wrap"><table>
                    <thead><tr>{attribution.headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
                    <tbody>{attributionRows.slice((attributionPage - 1) * attributionSize, attributionPage * attributionSize).map((row, index) => (
                      <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>
                    ))}{!attributionRows.length && <tr><td colSpan={attribution.headers.length}>Chưa có đơn phù hợp trong kỳ.</td></tr>}</tbody>
                  </table></div>
                  {attributionRows.length > attributionSize && <Pagination page={attributionPage} size={attributionSize} total={attributionRows.length}
                    pathname="/" params={expandedParams} pageKey="attributionPage" anchor="#care-attribution" />}
                </>}
              </div>
            </section>}</>
          )}
        </section>
      )}
      <div className="dashboard-workload-panels">
        <aside className="dashboard-workload-panels-inner">
          <section className="panel progress-card">
            <div className="panel-head">
              <div>
                <h2>Hiệu quả tháng này</h2>
                <p>{user && ["admin", "super_admin"].includes(user.role) ? "Trong phạm vi bạn được quản lý" : "Kết quả chăm sóc của bạn"}</p>
              </div>
            </div>
            <div className="progress-metric">
              <div>
                <span>Liên lạc được</span>
                <b>{(contactRate * 100).toFixed(1)}%</b>
              </div>
              <i>
                <em style={{ width: `${contactRate * 100}%` }} />
              </i>
              <small>
                {contacted} trên {activities.length} lượt chăm sóc
              </small>
            </div>
            <div className="progress-metric">
              <div>
                <span>Có kết quả mua lại / hẹn mua</span>
                <b>{(closeRate * 100).toFixed(1)}%</b>
              </div>
              <i>
                <em
                  className="green-bar"
                  style={{ width: `${closeRate * 100}%` }}
                />
              </i>
              <small>{closed} lượt có kết quả</small>
            </div>
          </section>
          <section className="panel focus-card">
            <div className="panel-head">
              <div>
                <h2>Cần chú ý</h2>
                <p>Tín hiệu cần theo dõi</p>
              </div>
            </div>
            {canOpenReports && <Link href="/reports">
              <Headphones />
              <span>
                <b>
                  {activities.filter((x) => x.adverseReaction).length} phản ứng
                  bất thường
                </b>
                <small>Kiểm tra lịch sử chăm sóc</small>
              </span>
              <ArrowRight />
            </Link>}
            {canOpenCustomers && <Link href="/customers">
              <ShoppingBag />
              <span>
                <b>
                  {data.customers.filter((x) => x.status === "due").length}{" "}
                  khách cần liên hệ
                </b>
                <small>Xem danh sách phụ trách</small>
              </span>
              <ArrowRight />
            </Link>}
          </section>
        </aside>
      </div>
      {sales && <DashboardSales sales={sales} days={salesDays} query={showWorkload ? expandedParams : {}} />}
    </>
  );
}
