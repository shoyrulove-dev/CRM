import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll, hasPermission } from "@/lib/session";
import { reportPeriod } from "@/lib/report-filters";
import { reportDay } from "@/lib/report-filters";
import { customerReportTotal } from "@/lib/customer-report-totals";
import { customerReportViews, isCustomerReportView, ltvRevenueBands } from "@/lib/customer-report-metrics";
import { attributionSettingsId, getCustomerReport, getDailyCareDetails, reviewPeriods, rfmFields, rfmSettingsId, validatedRfmThresholds } from "@/lib/customer-report-data";
import { validDay } from "@/lib/month-range";
import { collections, listCustomerContacts } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { writeAudit } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { Pagination, pageNumber } from "@/components/pagination";

export const dynamic = "force-dynamic";
const pathname = "/reports/customer-insights";

async function applyRfmGroup(id: string) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "reports") ||
      !hasPermission(user, "customers") || !hasDatabase()) redirect("/");
  const today = reportDay(new Date().toISOString());
  const report = await getCustomerReport("sales-rfm", {
    from: "2000-01-01", to: today, owner: "", product: "", customer: id, unit: "month",
  }, user);
  const row = report.rows.find(item => item[0] === id);
  const group = row?.at(-1);
  if (typeof group !== "string" || group === "Chờ đánh giá theo chu kỳ SKU") redirect(`${pathname}?view=sales-rfm&rfm=unavailable`);
  const customers = (await getDatabase()).collection(collections.customers);
  const previous = await customers.findOneAndUpdate({ id }, { $set: { rfmGroup: group, rfmRecordedOn: today } },
    { returnDocument: "before", projection: { rfmGroup: 1 } });
  if (previous && previous.rfmGroup !== group)
    await writeAudit(user, "update", "customer_rfm", id, { group: previous.rfmGroup }, { group, day: today });
  revalidatePath("/customers");
  redirect(`/customers/${encodeURIComponent(id)}`);
}

async function saveRfmThresholds(form: FormData) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "reports") || !hasDatabase()) redirect("/");
  const thresholds = validatedRfmThresholds(Object.fromEntries(rfmFields.map(({ key }) => [key, Number(form.get(key))])));
  if (!thresholds) redirect(`${pathname}?view=sales-rfm&rfm=invalid`);
  const collection = (await getDatabase()).collection(collections.settings);
  const old = await collection.findOneAndUpdate({ id: rfmSettingsId }, { $set: { thresholds } }, { upsert: true, returnDocument: "before" });
  await writeAudit(user, "update", "settings", rfmSettingsId, old?.thresholds, thresholds);
  revalidatePath(pathname);
}

async function saveAttributionDays(form: FormData) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "reports") || !hasDatabase()) return;
  const days = Number(form.get("days"));
  if (!Number.isInteger(days) || days < 1 || days > 90) return;
  const settings = (await getDatabase()).collection(collections.settings);
  const previous = await settings.findOneAndUpdate({ id: attributionSettingsId },
    { $set: { days } }, { upsert: true, returnDocument: "before" });
  if ((previous?.days ?? 7) !== days) await writeAudit(user, "update", "settings", attributionSettingsId, { days: previous?.days ?? 7 }, { days });
  revalidatePath(pathname);
}

export default async function CustomerInsightsPage({ searchParams }: {
  searchParams: Promise<{ view?: string; from?: string; to?: string; owner?: string; customer?: string; product?: string; unit?: string; page?: string; channel?: string; source?: string; rfm?: string; detailDay?: string; detailPage?: string; detailEmployee?: string; detailChannel?: string; detailGroup?: string; purchasePeriod?: string; purchaseCount?: string; careGap?: string; revenueBand?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "reports")) redirect("/");
  const params = await searchParams;
  const manager = canSeeAll(user);
  const view = isCustomerReportView(params.view) ? params.view : "care-days";
  const sales = view.startsWith("sales-");
  const legacySales = view === "sales-review" || view === "sales-orders";
  if (sales && !manager) redirect(pathname);
  const period = reportPeriod(params.from, params.to);
  if (!period) return <section className="panel report-formula"><p>Khoảng ngày không hợp lệ. Ngày kết thúc phải bằng hoặc sau ngày bắt đầu.</p><Link href={pathname}>Chọn lại bộ lọc</Link></section>;
  const { from, to } = period;
  const filters = {
    from, to, owner: manager ? params.owner || "" : "",
    channel: params.channel || "",
    source: view === "sales-retention" || view === "sales-ltv12" ? (params.source || "").slice(0, 160) : "",
    customer: legacySales || view === "care-days" ? "" : (params.customer || "").trim().slice(0, 100),
    product: legacySales || view === "care-days" ? "" : (params.product || "").trim().slice(0, 100),
    revenueBand: view === "sales-ltv12" && ltvRevenueBands.some(band => band.key === params.revenueBand) ? params.revenueBand! : "",
    purchaseCount: (view === "product-history" || view === "product-buyers") && ["1", "2", "3", "4+"].includes(params.purchaseCount || "") ? params.purchaseCount! : "",
    careGap: view === "sales-attribution" && ["0", "1-6", "7-14", "15+"].includes(params.careGap || "") ? params.careGap! : "",
    purchasePeriod: view === "sales-orders" ? (params.purchasePeriod || "").slice(0, 10) : "",
    unit: params.unit && Object.hasOwn(reviewPeriods, params.unit) ? params.unit : "month",
  };
  const report = await getCustomerReport(view, {
    ...filters, detailGroup: params.detailGroup, detailEmployee: params.detailEmployee, careChannel: view === "sales-care-summary" ? params.detailChannel : undefined,
  }, user);
  const totals = customerReportTotal(view, report.rows, report.headers.length);
  const size = 25;
  const page = Math.min(Math.max(1, Math.ceil(report.rows.length / size)), Math.max(1, Math.floor(Number(params.page) || 1)));
  const pagination = { view, ...filters };
  const cyclePairs = report.cyclePairs ?? [];
  const cyclePage = Math.min(pageNumber(params.detailPage), Math.max(1, Math.ceil(cyclePairs.length / size)));
  const groupDetails = report.groupDetails ?? [];
  const groupPage = Math.min(pageNumber(params.detailPage), Math.max(1, Math.ceil(groupDetails.length / size)));
  const hasGroupDetail = view === "sales-ltv12" || view === "sales-retention";
  const careDetails = report.careDetails ?? [];
  const careDetailPage = Math.min(pageNumber(params.detailPage), Math.max(1, Math.ceil(careDetails.length / size)));
  const selectedDay = validDay(params.detailDay);
  const detailDay = view === "care-days" && selectedDay && selectedDay >= from && selectedDay <= to ? selectedDay : "";
  const detailRows = detailDay ? await getDailyCareDetails(detailDay, filters.owner, user) : [];
  const detailPage = Math.min(pageNumber(params.detailPage), Math.max(1, Math.ceil(detailRows.length / size)));
  const visibleDetails = detailRows.slice((detailPage - 1) * size, detailPage * size);
  const contacts = visibleDetails.length ? await listCustomerContacts(visibleDetails.map(row => row.customerId), user) : [];
  const names = new Map(contacts.map(contact => [contact.id, contact.name]));
  const reportQuery = { ...pagination, page: String(page) };
  const exportQuery = new URLSearchParams({ ...filters, template: view });
  const viewFilter = { from, to, channel: filters.channel, owner: filters.owner };
  const canApplyRfm = view === "sales-rfm" && manager && !user.mustChangePassword && hasPermission(user, "customers") &&
    to >= reportDay(new Date().toISOString());
  function relatedDetail(row: (string | number)[]) {
    const value = (column: string) => String(row[report.headers.indexOf(column)] ?? "");
    const sku = value("SKU");
    const order = value("Mã đơn");
    const customer = value("Mã khách");
    const employee = value("Phụ trách CRM");
    if (order) return { label: "Mở đơn hàng", href: `/reports?${new URLSearchParams({
      ...viewFilter, owner: "", orders: "1", order,
    })}#orders-in-period` };
    if (view === "sales-review") return { label: "Xem đơn trong kỳ",
      href: `${pathname}?${new URLSearchParams({ ...viewFilter, view: "sales-orders", unit: filters.unit, purchasePeriod: value("Kỳ"),
        owner: employee === "Tổng toàn đội" || employee === "Tổng theo bộ lọc" ? filters.owner : employee || filters.owner })}` };
    if (sku && view !== "product-history") return { label: "Xem khách và lịch sử mua SKU",
      href: `${pathname}?${new URLSearchParams({ ...viewFilter, view: "product-history", product: sku, customer: filters.customer, purchaseCount: filters.purchaseCount })}` };
    if (customer && hasPermission(user, "customers")) return { label: "Mở lịch sử bán hàng của khách", href: `/customers/${encodeURIComponent(customer)}?tab=orders` };
    return null;
  }
  return <>
    <div className="page-heading compact">
      <div><p className="eyebrow">PHÂN TÍCH KHÁCH HÀNG</p><h1>{customerReportViews[view]}</h1></div>
      <div className="page-actions">
        {manager && <Link className="secondary-button" href="/customers">Nhập dữ liệu tại trang Khách hàng</Link>}
        <Link className="secondary-button" href={`/reports?${new URLSearchParams(viewFilter)}`}>Báo cáo tổng quan</Link>
      </div>
    </div>
    <div className="filter-chips">
      {Object.entries(customerReportViews).filter(([key]) => manager || !key.startsWith("sales-")).map(([key, label]) =>
        <Link key={key} className={`chip ${key === view ? "active" : ""}`} aria-current={key === view ? "page" : undefined}
          href={`${pathname}?${new URLSearchParams({ ...viewFilter, view: key, unit: filters.unit })}`}>{label}</Link>)}
    </div>
    <div className="panel insight-filters">
    <form className="report-filter" method="get">
      <input type="hidden" name="view" value={view} />
      {filters.purchasePeriod && <><input type="hidden" name="purchasePeriod" value={filters.purchasePeriod} /><input type="hidden" name="unit" value={filters.unit} />
        <Link className="chip" href={`${pathname}?${new URLSearchParams({ ...viewFilter, view: "sales-review", unit: filters.unit })}`}>Kỳ {filters.purchasePeriod} · Về báo cáo kỳ</Link></>}
      <label>Từ ngày<input name="from" type="date" defaultValue={from} required /></label>
      <label>Đến ngày<input name="to" type="date" defaultValue={to} required /></label>
      {manager && <label>{view === "care-days" || view === "sales-attribution" || view === "sales-care-summary" ? "Nhân viên chăm sóc" : "Phụ trách CRM"}
        <select name="owner" defaultValue={filters.owner}>
          <option value="">Tất cả nhân viên</option>
          {report.employees.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>}
      {view !== "care-days" ? <label>Kênh đơn hàng<select name="channel" defaultValue={filters.channel}>
        <option value="">Tất cả kênh</option>{report.channels.map(channel => <option key={channel}>{channel}</option>)}
      </select></label> : <input type="hidden" name="channel" value={filters.channel} />}
      {view === "sales-review" && <label>Nhóm theo
        <select name="unit" defaultValue={filters.unit}>{Object.entries(reviewPeriods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
      </label>}
      {(view === "sales-retention" || view === "sales-ltv12") && <label>Nguồn khách
        <select name="source" defaultValue={filters.source}><option value="">Tất cả nguồn</option>
          {report.sourceOptions?.map(source => <option key={source}>{source}</option>)}</select>
      </label>}
      {view === "sales-ltv12" && <label>Doanh thu<select name="revenueBand" defaultValue={filters.revenueBand}>
        <option value="">Tất cả mức doanh thu</option>
        {ltvRevenueBands.map(band => <option key={band.key} value={band.key}>{band.label}</option>)}
      </select></label>}
      {!legacySales && view !== "care-days" && view !== "sales-care-summary" && <>
        <label>Số điện thoại khách hàng<input name="customer" type="tel" placeholder="Nhập số điện thoại" defaultValue={filters.customer} maxLength={100} /></label>
        {view !== "sales-rfm" && <label>Sản phẩm<input name="product" placeholder="Tên hoặc SKU" defaultValue={filters.product} maxLength={100} /></label>}
      </>}
      {(view === "product-buyers" || view === "product-history") && <label>Số lần mua<select name="purchaseCount" defaultValue={filters.purchaseCount}>
        <option value="">Tất cả</option><option value="1">1 lượt</option><option value="2">2 lượt</option><option value="3">3 lượt</option><option value="4+">Trên 3 lượt</option>
      </select></label>}
      {view === "sales-attribution" && <label>Ngày từ lượt chăm đến mua<select name="careGap" defaultValue={filters.careGap}>
        <option value="">Tất cả</option><option value="0">0 ngày</option><option value="1-6">1–6 ngày</option><option value="7-14">7–14 ngày</option><option value="15+">Trên 14 ngày</option>
      </select></label>}
      <button className="secondary-button">Xem báo cáo</button>
      <a className="secondary-button" href={`/api/reports/export?${exportQuery}`}>Xuất Excel</a>
    </form>
    {manager && !user.mustChangePassword && report.attributionDays !== undefined && <form className="report-filter" action={saveAttributionDays}>
      <label>Số ngày xét lượt chăm trước đơn
        <input type="number" name="days" min="1" max="90" step="1" defaultValue={report.attributionDays} required />
      </label>
      <button className="secondary-button">Lưu cấu hình chung</button>
    </form>}
    </div>
    {manager && !user.mustChangePassword && report.thresholds && <form className="panel report-filter" action={saveRfmThresholds}>
      {rfmFields.map(field => <label key={field.key}>{field.label}
        <input name={field.key} type="number" min={field.min} max={field.max} step="1" defaultValue={report.thresholds?.[field.key]} required />
      </label>)}
      {params.rfm === "invalid" && <p role="alert">Kiểm tra các ngưỡng. Số ngày Đã rời bỏ phải lớn hơn số ngày Nguy cơ rời bỏ.</p>}
      <button className="secondary-button">Lưu ngưỡng xem trước</button>
    </form>}
    <p className="report-formula">
      {view === "sales-rfm" ? "Chọn khách có đơn trong kỳ, rồi tính lũy kế đến ngày kết thúc. Ưu tiên nhóm VIP, sau đó đến Khách mới. Các nhóm còn lại dùng ngày dự kiến hết muộn nhất trong các SKU tính được. Bảng chỉ xem trước."
        : view === "sales-retention" ? "Khoảng ngày lọc theo đơn đầu tiên ghi nhận. Mỗi ô là tỷ lệ khách quay lại mua trong tháng tương ứng. Tháng chưa kết thúc để trống."
        : view === "sales-care-summary" ? `Doanh thu lấy theo đơn trong kỳ và gắn với lượt liên lạc thành công gần nhất trong ${report.attributionDays} ngày trước đơn. Doanh số mua lại ghi theo phần doanh số trên đơn và kênh chăm gần nhất; đơn tự mua quy đổi theo kênh bán. Lượt chăm tính trên mọi kênh bán.`
        : view === "sku-cycle" ? "Chu kỳ thực tế là trung vị số ngày giữa hai đơn cùng SKU chia cho số hộp của đơn trước. Tỷ lệ tái mua chỉ tính nhóm đã đủ 90 ngày theo dõi. Chu kỳ lý thuyết lấy từ cấu hình SKU. Phiếu sức khỏe đếm theo ngày tạo phiếu và không lọc theo kênh bán."
        : view === "sales-ltv12" ? "Chọn kỳ chứa đơn đầu tiên. LTV tính doanh thu 12 tháng đầu theo lịch sử đã có trong CRM và chỉ lấy khách đã đủ thời gian theo dõi tính đến ngày kết thúc báo cáo. Doanh thu khách chưa đủ 12 tháng tính đến ngày chốt. Nếu đơn đầu có nhiều SKU, khách có thể xuất hiện ở nhiều nhóm. Bộ lọc cộng doanh thu hai nhóm khách của từng dòng SKU. Dòng tổng cộng các nhóm SKU đang hiển thị."
        : view === "sales-attribution" ? `Mỗi đơn được gắn với lượt liên lạc thành công gần nhất trong ${report.attributionDays} ngày trước đơn. Đơn cũ chỉ có ngày sẽ xét từ ngày trước đó. Doanh thu này theo nhân viên chăm sóc. Đúng ngày hết liệu trình khi ít nhất một SKU mua lại có ngày dự kiến hết cách ngày đơn tối đa 3 ngày, theo giờ Việt Nam.`
        : sales ? "Tính theo đơn CRM và các đợt lịch sử mua đã duyệt. Tỷ lệ khách mua lần đầu tính trên khách có đơn trong kỳ. Một khách có thể mua lần đầu rồi mua lại trong cùng kỳ."
        : view === "care-days" ? "Mỗi khách chỉ tính một lần mỗi ngày theo giờ Việt Nam. Lượt chăm sóc tính theo số nhật ký đã ghi. Dòng tổng cộng cộng số từng ngày."
          : "Mỗi đơn mua có SKU được tính một lần cho khách và sản phẩm đó. Các dòng thiếu SKU, đơn hủy và đơn trả hàng được loại khỏi báo cáo."}
    </p>
    <section className="panel list-panel">
      {params.rfm === "unavailable" && <p role="alert">Chưa có nhóm RFM đủ dữ liệu để lưu cho hồ sơ này.</p>}
      {canApplyRfm && <p className="report-formula">Lưu nhóm RFM theo dữ liệu hiện tại. Phân nhóm nhập tay vẫn được giữ trên hồ sơ.</p>}
      <div className="table-wrap">
        <table>
          <thead><tr>{report.headers.map(header => <th scope="col" key={header}>{header}</th>)}<th scope="col">Chi tiết</th>{canApplyRfm && <th scope="col">Thao tác</th>}</tr></thead>
          <tbody>
          <tr className="report-total">
            <th scope="row">{totals[0]}</th>
            {totals.slice(1).map((value, index) => <td key={index}>{typeof value === "number" ? value.toLocaleString("vi-VN") : "—"}</td>)}
            <td />{canApplyRfm && <td />}
          </tr>
            {report.rows.slice((page - 1) * size, page * size).map((row, index) => {
              const detail = relatedDetail(row);
              return <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}
                {view === "care-days" && <td><Link className="secondary-button"
                  href={`${pathname}?${new URLSearchParams({ ...reportQuery, detailDay: String(row[0]) })}#daily-care-detail`}>Xem chi tiết</Link></td>}
                {view === "sales-care-summary" && <td><Link className="secondary-button"
                  href={`${pathname}?${new URLSearchParams({ ...reportQuery, detailEmployee: String(row[0]), detailChannel: String(row[1]) })}#care-revenue-detail`}>Xem chi tiết</Link></td>}
                {(hasGroupDetail || view === "sku-cycle") && <td><Link className="secondary-button"
                  href={`${pathname}?${new URLSearchParams({ ...reportQuery, detailGroup: String(row[0]) })}#group-detail`}>Xem chi tiết</Link></td>}
                {!hasGroupDetail && view !== "sku-cycle" && view !== "care-days" && view !== "sales-care-summary" && <td><details>
                  <summary>Xem chi tiết</summary>
                  <dl>{report.headers.map((header, column) => <div key={column}>
                    <dt>{header}</dt><dd>{row[column] ?? "—"}</dd>
                  </div>)}</dl>
                  {detail && <Link href={detail.href}>{detail.label}</Link>}
                </details></td>}
                {canApplyRfm && <td>{row.at(-1) !== "Chờ đánh giá theo chu kỳ SKU" && <form action={applyRfmGroup.bind(null, String(row[0]))}>
                  <button className="secondary-button">Lưu nhóm RFM</button>
                </form>}</td>}</tr>; })}
            {!report.rows.length && <tr><td colSpan={report.headers.length + Number(canApplyRfm) + 1}>Chưa có dữ liệu theo bộ lọc.</td></tr>}
          </tbody>

        </table>
      </div>
      <Pagination page={page} size={size} total={report.rows.length} pathname={pathname} params={pagination} />
    </section>
    {view === "sku-cycle" && params.detailGroup && report.rows.some(row => row[0] === params.detailGroup) && <section id="group-detail" className="panel list-panel">
      <div className="panel-head"><div><h2>Cặp đơn tính chu kỳ · {params.detailGroup}</h2><p>{cyclePairs.length.toLocaleString("vi-VN")} cặp đơn</p></div>
        <Link className="secondary-button" href={`${pathname}?${new URLSearchParams(reportQuery)}`}>Đóng chi tiết</Link></div>
      <div className="table-wrap"><table><thead><tr><th>Mã khách</th><th>Đơn trước</th><th>Đơn sau</th><th>Số hộp đơn trước</th><th>Số ngày giữa hai đơn</th><th>Ngày / hộp</th></tr></thead>
        <tbody>{cyclePairs.slice((cyclePage - 1) * size, cyclePage * size).map((pair, index) => <tr key={index}>
          <td>{hasPermission(user, "customers") ? <Link href={`/customers/${encodeURIComponent(pair.customerId)}?tab=orders`}>{pair.customerId}</Link> : pair.customerId}</td>
          <td>{pair.firstCode} · {pair.firstDay}</td><td>{pair.nextCode} · {pair.nextDay}</td><td>{pair.quantity}</td><td>{pair.days}</td>
          <td>{pair.daysPerBox.toLocaleString("vi-VN", { maximumFractionDigits: 2 })}</td>
        </tr>)}{!cyclePairs.length && <tr><td colSpan={6}>Chưa có cặp đơn đủ dữ liệu trong kỳ.</td></tr>}</tbody>
      </table></div>
      <Pagination page={cyclePage} size={size} total={cyclePairs.length} pathname={pathname} pageKey="detailPage"
        params={{ ...reportQuery, detailGroup: params.detailGroup }} anchor="#group-detail" />
    </section>}
    {hasGroupDetail && params.detailGroup && report.rows.some(row => row[0] === params.detailGroup) && <section id="group-detail" className="panel list-panel">
      <div className="panel-head"><div><h2>{view === "sales-ltv12" ? "Khách theo SKU đơn đầu" : "Khách theo tháng mua đầu"} · {params.detailGroup}</h2>
        <p>{groupDetails.length.toLocaleString("vi-VN")} khách trong nhóm</p></div>
        <Link className="secondary-button" href={`${pathname}?${new URLSearchParams(reportQuery)}`}>Đóng chi tiết</Link></div>
      <div className="table-wrap"><table><thead><tr><th>Khách hàng</th><th>Đơn đầu</th><th>Ngày mua đầu</th>
        <th>{view === "sales-ltv12" ? "Doanh thu ghi nhận" : "Tháng tái mua đã kết thúc"}</th></tr></thead>
        <tbody>{groupDetails.slice((groupPage - 1) * size, groupPage * size).map(row => <tr key={row.customerId}>
          <td>{hasPermission(user, "customers") ? <Link href={`/customers/${encodeURIComponent(row.customerId)}?tab=orders`}>{row.name}</Link> : row.name}</td>
          <td>{row.firstCode}</td><td>{row.firstDay}</td><td>{typeof row.value === "number" ? `${row.value.toLocaleString("vi-VN")} đ` : row.value}{row.mature === false && <small> · Chưa đủ 12 tháng</small>}</td>
        </tr>)}</tbody></table></div>
      <Pagination page={groupPage} size={size} total={groupDetails.length} pathname={pathname} pageKey="detailPage"
        params={{ ...reportQuery, detailGroup: params.detailGroup }} anchor="#group-detail" />
    </section>}
    {view === "sales-care-summary" && params.detailEmployee !== undefined && params.detailChannel !== undefined && <section id="care-revenue-detail" className="panel list-panel">
      <div className="panel-head"><h2>{params.detailEmployee || "Chưa rõ nhân viên"} · {params.detailChannel || "Chưa rõ kênh"}</h2>
        <Link className="secondary-button" href={`${pathname}?${new URLSearchParams(reportQuery)}`}>Đóng chi tiết</Link></div>
      <div className="table-wrap"><table><thead><tr><th>Ngày</th><th>Khách hàng</th><th>Loại</th><th>Nội dung</th><th>Doanh thu</th></tr></thead>
        <tbody>{careDetails.slice((careDetailPage - 1) * size, careDetailPage * size).map(item => <tr key={`${item.repeatSale}-${item.revenue === null}-${item.id}`}>
          <td>{reportDay(item.date)}</td><td>{hasPermission(user, "customers") ? <Link href={`/customers/${encodeURIComponent(item.customerId)}?tab=${item.revenue === null ? "care" : "orders"}`}>{item.name || item.customerId}</Link> : item.name || item.customerId}</td>
          <td>{item.repeatSale ? "Doanh số mua lại" : item.revenue === null ? "Lượt chăm trong kỳ" : "Đơn được gắn"}</td><td>{item.label}</td>
          <td>{item.revenue === null ? "—" : `${item.revenue.toLocaleString("vi-VN")} đ`}</td>
        </tr>)}{!careDetails.length && <tr><td colSpan={5}>Chưa có dữ liệu phù hợp.</td></tr>}</tbody>
      </table></div>
      <Pagination page={careDetailPage} size={size} total={careDetails.length} pathname={pathname} pageKey="detailPage"
        params={{ ...reportQuery, detailEmployee: params.detailEmployee, detailChannel: params.detailChannel }} anchor="#care-revenue-detail" />
    </section>}
    {detailDay && <section id="daily-care-detail" className="panel list-panel">
      <div className="panel-head">
        <div><h2>Chi tiết chăm sóc ngày {detailDay.split("-").reverse().join("/")}</h2>
          <p>{detailRows.length.toLocaleString("vi-VN")} lượt chăm sóc{filters.owner ? ` · ${filters.owner}` : ""}</p></div>
        <Link className="secondary-button" href={`${pathname}?${new URLSearchParams(reportQuery)}`}>Đóng chi tiết</Link>
      </div>
      <div className="table-wrap"><table>
        <thead><tr>{["Giờ", "Khách hàng", "Nhân viên", "Kênh", "Mục đích", "Liên hệ", "Kết quả", "Ghi chú"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{visibleDetails.map(item => <tr key={item.id}>
          <td>{item.occurredAt === detailDay ? "—" : new Date(item.occurredAt).toLocaleTimeString("vi-VN", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" })}</td>
          <td>{names.get(item.customerId) && hasPermission(user, "customers")
            ? <Link href={`/customers/${encodeURIComponent(item.customerId)}?tab=care`}>{names.get(item.customerId)}</Link>
            : names.get(item.customerId) || item.customerId}</td>
          <td>{item.employee}</td><td>{item.channel}</td><td>{item.purpose}</td><td>{item.contactStatus}</td><td>{item.result}</td><td>{item.note || "—"}</td>
        </tr>)}{!visibleDetails.length && <tr><td colSpan={8}>Chưa có nhật ký phù hợp.</td></tr>}</tbody>
      </table></div>
      <Pagination page={detailPage} size={size} total={detailRows.length} pathname={pathname}
        params={{ ...reportQuery, detailDay }} pageKey="detailPage" anchor="#daily-care-detail" />
    </section>}
  </>;
}
