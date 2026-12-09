import Link from "next/link";
import {
  ArrowRight,
  CalendarCheck2,
  ChevronDown,
  ChevronUp,
  Archive,
  Ticket,
  Clock,
  UsersRound,
} from "lucide-react";
import { getDashboardCareOverview, getDashboardCareWorkload } from "@/lib/data-store";
import { canSeeAll, hasPermission, roleLabel } from "@/lib/session";
import { getCurrentUser } from "@/lib/current-user";
import { monthEnd, validDay } from "@/lib/month-range";
import { reportDay } from "@/lib/report-filters";
import { attentionLabels, getDashboardAttention } from "@/lib/dashboard-attention";
import { getDashboardSales } from "@/lib/dashboard-sales";
import { DashboardSales } from "@/components/dashboard-sales";
import { DashboardPeriodFields } from "@/components/dashboard-period-fields";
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
  searchParams: Promise<{ workload?: string; from?: string; to?: string; month?: string; year?: string; period?: string; employee?: string; channel?: string; sort?: string; direction?: string; attribution?: string; attributionPage?: string; attributionStatus?: string; attributionEmployee?: string }>;
}) {
  const [user, params] = await Promise.all([getCurrentUser(), searchParams]);
  const today = reportDay(new Date().toISOString());
  const canViewCustomers = hasPermission(user, "customers") || hasPermission(user, "reports");
  const canViewCare = hasPermission(user, "care") || hasPermission(user, "reports");
  const canOpenCustomers = hasPermission(user, "customers");
  const canOpenReports = hasPermission(user, "reports");
  const showWorkload = Boolean(user && canViewCare && params.workload === "1");
  const channels = ["Gọi điện", "Zalo", "Facebook", "SMS", "Trực tiếp"] as const;
  const channel = channels.find(item => item === params.channel) || "";
  const employee = canSeeAll(user) && typeof params.employee === "string" ? params.employee.slice(0, 120) : "";
  const explicitRange = Boolean(params.from || params.to);
  const monthFilter = (params.period === "month" || (!params.period && !explicitRange)) && typeof params.month === "string" && monthEnd(params.month) ? params.month : "";
  const yearFilter = (params.period === "year" || (!params.period && !explicitRange)) && typeof params.year === "string" && /^20\d{2}$/.test(params.year) ? params.year : "";
  const from = monthFilter ? `${monthFilter}-01` : yearFilter ? `${yearFilter}-01-01` : params.from || params.to || today;
  const to = monthFilter ? monthEnd(monthFilter)! : yearFilter ? `${yearFilter}-12-31` : params.to || from;
  const validRange = validDay(from) && validDay(to) && from <= to &&
    (params.period !== "month" || Boolean(monthFilter)) && (params.period !== "year" || Boolean(yearFilter));
  const actualTo = to > today ? today : to;
  const hasActualDays = validRange && from <= actualTo;
  const showAttribution = Boolean(showWorkload && canOpenReports && params.attribution === "1" && hasActualDays);
  const [overview, workloadRows, attribution, sales, attention] = await Promise.all([
    user ? getDashboardCareOverview(user, validRange ? from : today, validRange ? actualTo : today, employee, channel, canViewCustomers, canViewCare) : null,
    showWorkload && user && hasActualDays ? getDashboardCareWorkload(user, from, actualTo, employee, channel) : [],
    showAttribution ? getCustomerReport("sales-attribution", { from, to: actualTo, owner: employee, customer: "", product: "", unit: "", includeUnattributed: true, careChannel: channel }, user) : null,
    user && canOpenReports && !user.mustChangePassword && hasActualDays ? getDashboardSales(user, from, actualTo, employee, channel) : null,
    user ? getDashboardAttention(user, { from: validRange ? from : today, to: validRange ? to : today, owner: employee, channel }) : null,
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
  const filters = { from, to, employee, channel };
  const workloadParams = { ...filters, workload: "1", sort, direction: ascending ? "asc" : "desc" };
  const expandedParams = { ...workloadParams, ...(showAttribution ? { attribution: "1", attributionStatus, attributionEmployee } : {}) };
  const attributionHref = `/?${new URLSearchParams(showAttribution ? workloadParams : { ...workloadParams, attribution: "1" })}#care-attribution`;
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
  const isToday = from === today && to === today;
  const attentionQuery = { from: validRange ? from : today, to: validRange ? to : today, ...(employee ? { owner: employee } : {}) };
  const careAttentionQuery = new URLSearchParams({ ...attentionQuery, ...(channel ? { channel } : {}) });
  const dueCount = overview?.pending ?? 0;
  const stats = [
    { label: "Tổng khách hàng trong kỳ", value: overview?.customerCount ?? 0,
      note: channel ? "Khách có lịch hoặc lượt chăm theo kênh đã chọn" : "Khách có đơn mua, lịch hoặc lượt chăm trong kỳ", icon: UsersRound, tone: "blue" },
    { label: isToday ? "Tổng khách cần chăm hôm nay" : "Tổng khách cần chăm trong kỳ", value: dueCount,
      note: "Khách có lịch đang chờ trong kỳ", icon: CalendarCheck2, tone: "orange" },
  ];
  const metrics = overview ? [
    { label: "Khách đã chăm", count: overview.cared, numerator: overview.caredScheduled, denominator: overview.scheduled, basis: "khách có lịch trong kỳ" },
    { label: "Liên hệ được", count: overview.contacted, numerator: overview.contacted, denominator: overview.cared, basis: "khách đã chăm" },
    { label: "Có kết quả / hẹn mua", count: overview.result, numerator: overview.result, denominator: overview.cared, basis: "khách đã chăm" },
    { label: "Không liên hệ được", count: overview.unreachable, numerator: overview.unreachable, denominator: overview.cared, basis: "khách đã chăm" },
  ] : [];
  const toggleHref = `/?${new URLSearchParams(showWorkload ? filters : workloadParams)}#${showWorkload ? "care-workload-toggle" : "care-workload"}`;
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
            {dueCount ? `Có ${dueCount} khách cần chăm ${isToday ? "hôm nay" : "trong kỳ"}.` : "Chưa có khách cần chăm trong kỳ."}
          </span>
        </div>
        <div className="welcome-actions">
          {canOpenCustomers && (
            <Link className="secondary-button" href="/customers">
              Xem khách hàng
            </Link>
          )}
          {canViewCare && (
            <Link className="primary-button" href={`/care?${new URLSearchParams({ ...attentionQuery, ...(channel ? { careChannel: channel } : {}) })}`}>
              <CalendarCheck2 size={17} />
              Mở lịch chăm sóc
            </Link>
          )}
        </div>
      </section>
      <form action="/" method="get" className="panel report-filter dashboard-overview-filter" key={`${from}/${to}/${employee}/${channel}`}>
        {showWorkload && <input type="hidden" name="workload" value="1" />}
        {showAttribution && <input type="hidden" name="attribution" value="1" />}
        {showAttribution && <input type="hidden" name="attributionStatus" value={attributionStatus} />}
        {attributionEmployee && <input type="hidden" name="attributionEmployee" value={attributionEmployee} />}
        {showWorkload && <input type="hidden" name="sort" value={sort} />}
        {showWorkload && <input type="hidden" name="direction" value={ascending ? "asc" : "desc"} />}
        <Link className={from === today && to === today ? "primary-button" : "secondary-button"}
          href={`/?${new URLSearchParams({ ...(showWorkload ? expandedParams : filters), from: today, to: today })}`}>Hôm nay</Link>
        <DashboardPeriodFields from={from} to={to} />
        {canSeeAll(user) && <label>Nhân viên<select name="employee" defaultValue={employee}>
          <option value="">Tất cả nhân viên</option>{[...new Set([...(overview?.staff ?? []), ...(employee ? [employee] : []), "Chưa phân công"])].map(name => <option key={name}>{name}</option>)}
        </select></label>}
        {canViewCare && <label>Kênh<select name="channel" defaultValue={channel}><option value="">Tất cả kênh</option>
          {channels.map(item => <option key={item}>{item}</option>)}</select></label>}
        <button className="primary-button">Lọc</button>
        {validRange && <small>Đang lọc <strong>{dateLabel(from)}{from !== to && ` – ${dateLabel(to)}`}</strong></small>}
        {channel && canOpenReports && <small>Doanh số tính theo kênh bán trùng tên. Đối chiếu đơn và lượt chăm sóc dùng kênh của nhật ký.</small>}
      </form>
      {validRange && to > today && <p role="status">{hasActualDays ? `Số liệu thực tế đến ${dateLabel(actualTo)}.` : "Kỳ đã chọn chưa đến."}</p>}
      {!validRange && <p role="alert">Khoảng ngày không hợp lệ. Đang hiển thị số liệu chăm sóc hôm nay.</p>}
      <section className="stat-grid dashboard-overview-stats">
        {stats.map((s) => {
          const I = s.icon;
          return (
            <article className="stat-card" key={s.label}>
              <div className={`stat-icon ${s.tone}`}>
                <I size={20} />
              </div>
              <div className="stat-main">
                <span>{s.label}</span>
                {s.icon === CalendarCheck2 && canViewCare ? (
                  <strong><Link className="dashboard-workload-link" href={toggleHref}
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
      {(canViewCare || hasPermission(user, "tickets")) && <div className="dashboard-overview-panels">
        {canViewCare && <section className="panel progress-card">
          <div className="panel-head"><div><h2>Hiệu quả chăm sóc</h2><p>{dateLabel(validRange ? from : today)} – {dateLabel(validRange ? to : today)}</p></div></div>
          {metrics.map(metric => {
            const rate = metric.denominator ? 100 * metric.numerator / metric.denominator : 0;
            return <div className="progress-metric" key={metric.label}>
              <div><span>{metric.label}</span><b>{metric.count.toLocaleString("vi-VN")} khách · {metric.denominator ? `${rate.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%` : "—"}</b></div>
              <i><em style={{ width: `${rate}%` }} /></i>
              <small>{metric.numerator}/{metric.denominator} {metric.basis}</small>
            </div>;
          })}
        </section>}
        <section className="panel focus-card dashboard-care-attention">
          <div className="panel-head"><h2>Cần chú ý xử lý</h2></div>
          {hasPermission(user, "tickets") && <Link href={`/tickets?${new URLSearchParams(attentionQuery)}`}>
            <Ticket size={18} /><span>Số phiếu yêu cầu phát sinh <small>Phiếu đã đóng / Tổng số phiếu</small></span>
            <strong>{attention?.tickets.closed ?? 0} / {attention?.tickets.total ?? 0}</strong><ArrowRight size={17} aria-hidden="true" />
          </Link>}
          {hasPermission(user, "care") && ([
            ["overdue", Clock], ["due", CalendarCheck2], ["archived", Archive],
          ] as const).map(([kind, Icon]) => <Link key={kind} href={`/care?${careAttentionQuery}&attention=${kind}#care-attention`}>
            <Icon size={18} /><span>{attentionLabels[kind]}</span>
            <strong>{attention?.[kind].length ?? 0}</strong><ArrowRight size={17} aria-hidden="true" />
          </Link>)}
        </section>
      </div>}
      {showWorkload && (
        <section id="care-workload" className="panel dashboard-workload">
          <div className="panel-head">
            <div><h2>Công việc theo nhân viên</h2>
              {validRange && <p role="status">Đang xem <strong>{from === to ? dateLabel(from) : `${dateLabel(from)} – ${dateLabel(to)}`}</strong></p>}
              <p>Bộ lọc áp dụng cho nhiệm vụ, số chưa xử lý, tỷ lệ hoàn thành và kết quả chăm sóc trong kỳ.</p>
            </div>
            <Link href={toggleHref} className="secondary-button dashboard-workload-collapse" title="Ẩn chi tiết" aria-label="Ẩn chi tiết">
              <ChevronUp size={18} aria-hidden />
            </Link>
          </div>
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
      {sales && <DashboardSales sales={sales} />}
    </>
  );
}
