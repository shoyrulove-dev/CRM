import { careMilestoneLabel } from "@/lib/care-milestone-label";
import { CalendarDays, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { CreateActivityButton } from "@/components/create-activity-button";
import { CreateCareButton } from "@/components/create-care-button";
import { StatusPill } from "@/components/status-pill";
import { collections, getCarePageData, getCareTaskActivities, listProductCatalog } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { loadSalesChannels, salesChannelLabel } from "@/lib/sales-channel-map";
import { LazyCreateButton } from "@/components/lazy-create-button";
import { CareTaskActions } from "@/components/care-task-actions";
import { getCurrentUser } from "@/lib/current-user";
import { canApplyCareCleanup, canSeeAll, hasPermission } from "@/lib/session";
import { redirect } from "next/navigation";
import { listUsers } from "@/lib/users";
import { BulkCareButton } from "@/components/bulk-care-button";
import { attentionKinds, attentionLabels, getDashboardAttention } from "@/lib/dashboard-attention";
import { Pagination, pageNumber } from "@/components/pagination";
import { monthStart, monthEnd } from "@/lib/month-range";
import { reportDay } from "@/lib/report-filters";
import type { SalesOrder } from "@/lib/types";
import { MonthShortcuts } from "@/components/month-shortcuts";
import { CareOptionsButton } from "@/components/care-options-button";
import { CareProgramManager } from "@/components/care-program-manager";
import { recurrenceOptions } from "@/lib/care-recurrence";
import { listCareReactivation, listSpecialCare, previewCareCleanup } from "@/lib/care-cleanup-preview";
import { CareCleanupApproval } from "@/components/care-cleanup-approval";
import { healthHoldMessage, isHealthHeld, openHealthHolds, repurchaseSku } from "@/lib/health-care-hold";
import "../care-import.css";

export const dynamic = "force-dynamic";
function careDate(value: string) {
  const d = new Date(value);
  if (!Number.isNaN(d.getTime()))
    return {
      time: d.toLocaleTimeString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Bangkok",
      }),
      date: d.toLocaleDateString("vi-VN", { timeZone: "Asia/Bangkok" }),
    };
  const p = value.split(",");
  return { time: (p[1] || value).trim(), date: (p[0] || "").trim() };
}
export default async function CarePage({
  searchParams,
}: {
  searchParams: Promise<{
    date?: string;
    from?: string;
    to?: string;
    owner?: string;
    q?: string;
    channel?: string;
    status?: string;
    task?: string;
    page?: string;
    cleanup?: string;
    cleanupOwner?: string;
    cleanupSegment?: string;
    cleanupPage?: string;
    reactivationPage?: string;
    specialCarePage?: string;
    attention?: string;
    careChannel?: string;
    kind?: string;
    product?: string;
    lateBucket?: string;
    purchaseSort?: string;
    work?: string;
  }>;
}) {
  const params = await searchParams,
    user = await getCurrentUser();
  if (!user || !hasPermission(user, "care")) redirect("/");
  const monthDate = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
  const [year, month] = monthDate.split("-").map(Number);
  const activeMonth = ([0, -1] as const).find(offset => {
    const start = new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(year, month + offset, 0)).toISOString().slice(0, 10);
    return !params.date && params.from === start && params.to === end;
  });
  const kind = params.kind === "occasion" ? "occasion" : params.kind === "special" ? "special" : "treatment";
  function careLink(changes: Record<string, string>, anchor = "") {
    const query = new URLSearchParams(Object.entries({ ...params, ...changes }).filter((entry): entry is [string, string] => Boolean(entry[1])));
    return `/care?${query}${anchor}`;
  }
  const owner = canSeeAll(user) ? params.owner || "" : user.name;
  const attentionKind = attentionKinds.find(kind => kind === params.attention);
  if (attentionKind) {
    const attention = await getDashboardAttention(user, params);
    const allRows = attention[attentionKind];
    const work = params.work === "1" && attentionKind !== "archived";
    const db = hasDatabase() ? await getDatabase() : null;
    const customerIds = allRows.flatMap(row => ("dueAt" in row ? row.customerId : row.id) || []);
    const [orders, staff] = await Promise.all([
      db && customerIds.length ? db.collection<SalesOrder>(collections.orders).find(
        { customerId: { $in: customerIds }, status: "Mua hàng", deliveryState: { $nin: ["returned", "not_shipped"] } },
        { projection: { _id: 0, customerId: 1, orderDate: 1, products: 1 } },
      ).toArray() : [],
      canSeeAll(user) ? listUsers() : [],
    ]);
    const today = reportDay(new Date().toISOString());
    const end = params.to && params.to < today ? params.to : today;
    const histories = new Map<string, { count: number; products: Map<string, string> }>();
    const products = new Map<string, string>();
    for (const order of orders) {
      const day = reportDay(order.orderDate);
      if (!day || day > end) continue;
      const history = histories.get(order.customerId) ?? { count: 0, products: new Map<string, string>() };
      history.count++;
      for (const line of order.products ?? []) {
        const name = line.name?.trim(), key = line.sku?.trim().toUpperCase() || name;
        if (!key) continue;
        history.products.set(key, name || key);
        products.set(key, name || key);
      }
      histories.set(order.customerId, history);
    }
    const buckets = [
      ["under7", "Dưới 7 ngày", 1, 6],
      ["7-29", "7–29 ngày", 7, 29],
      ["30-59", "30–59 ngày", 30, 59],
      ["60-90", "60–90 ngày", 60, 90],
      ["91-179", "Trên 90, dưới 180 ngày", 91, 179],
    ] as const;
    const bucket = attentionKind === "overdue" ? buckets.find(([key]) => key === params.lateBucket) : undefined;
    const rows = allRows.map(row => {
      const customerId = "dueAt" in row ? row.customerId : row.id;
      const history = histories.get(customerId || "");
      const lateDays = "dueAt" in row ? Math.max(0, (Date.parse(today) - Date.parse(reportDay(row.dueAt))) / 86400000) : 0;
      return { row, customerId, history, lateDays };
    }).filter(({ history, lateDays }) => (!params.product || history?.products.has(params.product)) &&
      (!bucket || (lateDays >= bucket[2] && lateDays <= bucket[3])));
    if (params.purchaseSort === "desc" || params.purchaseSort === "asc") {
      rows.sort((a, b) => ((b.history?.count ?? 0) - (a.history?.count ?? 0)) * (params.purchaseSort === "desc" ? 1 : -1));
    }
    const size = 20;
    const page = Math.min(pageNumber(params.page), Math.max(1, Math.ceil(rows.length / size)));
    const visibleRows = rows.slice((page - 1) * size, page * size);
    const holds = work ? await openHealthHolds(visibleRows.flatMap(({ customerId }) => customerId || [])) : new Set<string>();
    const query = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => Boolean(entry[1])));
    query.set("work", work ? "" : "1");
    return <>
      <div className="page-heading compact">
        <div><h1>Lịch chăm sóc</h1><p>Nhân viên: {owner || "Tất cả nhân viên"}</p></div>
        {attentionKind !== "archived" && <Link className="secondary-button" href={`/care?${query}#care-attention`}>
          {work ? "Xem danh sách" : "Mở lịch chăm sóc"}
        </Link>}
      </div>
      <section id="care-attention" className="panel list-panel">
        <div className="panel-head"><div>
          <h2>{attentionLabels[attentionKind]}</h2>
          <p>{rows.length.toLocaleString("vi-VN")} khách hàng</p>
        </div></div>
        <form className="list-toolbar" method="get" action="/care#care-attention">
          {["attention", "from", "to", "channel", "work"].map(name => <input key={name} type="hidden" name={name} value={params[name as keyof typeof params] || ""} />)}
          {canSeeAll(user) && <label>Nhân viên <select name="owner" defaultValue={owner}>
            <option value="">Tất cả nhân viên</option>
            {[...new Set([owner, "Chưa phân công", ...staff.filter(item => item.active).map(item => item.name)])].filter(Boolean).map(name => <option key={name}>{name}</option>)}
          </select></label>}
          <label>Sản phẩm đã mua <select name="product" defaultValue={params.product || ""}>
            <option value="">Tất cả sản phẩm</option>
            {[...products].sort((a, b) => a[1].localeCompare(b[1], "vi")).map(([key, name]) =>
              <option key={key} value={key}>{name === key ? name : `${name} (${key})`}</option>)}
          </select></label>
          {attentionKind === "overdue" && <label>Thời gian quá hạn <select name="lateBucket" defaultValue={params.lateBucket || ""}>
            <option value="">Tất cả</option>{buckets.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>}
          <label>Số lần mua <select name="purchaseSort" defaultValue={params.purchaseSort || ""}>
            <option value="">Theo ngày hẹn</option><option value="desc">Nhiều nhất trước</option><option value="asc">Ít nhất trước</option>
          </select></label>
          <button className="secondary-button">Lọc danh sách</button>
        </form>
        <div className="table-wrap"><table>
          <thead><tr><th>Khách hàng</th><th>Phụ trách</th><th>{attentionKind === "archived" ? "Ngày lưu trữ" : "Ngày hẹn"}</th><th>Sản phẩm đã mua</th><th>Số lần mua</th>{attentionKind === "overdue" && <th>Quá hạn</th>}{work && <th>Chăm sóc</th>}</tr></thead>
          <tbody>{visibleRows.map(({ row, customerId, history, lateDays }) => {
            const name = "dueAt" in row ? row.customer : row.name;
            const date = "dueAt" in row ? row.dueAt : row.inactivityArchivedAt;
            const href = hasPermission(user, "customers") && customerId
              ? `/customers/${encodeURIComponent(customerId)}?tab=reminders`
              : "dueAt" in row ? `/care?task=${encodeURIComponent(row.id)}` : "";
            return <tr key={row.id}>
              <td>{href ? <Link href={href}>{name}</Link> : name}</td>
              <td>{row.owner || "Chưa phân công"}</td>
              <td>{date ? careDate(date).date : "—"}</td>
              <td title={history?.products.size ? [...history.products.values()].join(", ") : undefined}>{history?.products.size ? [...history.products.keys()].join(", ") : "—"}</td>
              <td>{history?.count ?? 0}</td>
              {attentionKind === "overdue" && <td>{lateDays} ngày</td>}
              {work && "dueAt" in row && customerId && <td>{isHealthHeld(row, holds)
                ? healthHoldMessage : <CreateActivityButton customerId={customerId} orders={[]} task={row} customer={{ id: customerId, name: row.customer, phone: row.phone || "", owner: row.owner }}
                    employees={canSeeAll(user) ? [...new Set([row.owner, ...staff.filter(item => item.active).map(item => item.name)].filter(Boolean))] : [user.name]} />}</td>}
            </tr>;
          })}{!rows.length && <tr><td colSpan={5 + Number(attentionKind === "overdue") + Number(work)}>Chưa có khách hàng phù hợp.</td></tr>}</tbody>
        </table></div>
        <Pagination page={page} size={size} total={rows.length} pathname="/care" params={params} anchor="#care-attention" />
      </section>
    </>;
  }
  const [careData, allUsers, productCatalog] = await Promise.all([
      getCarePageData({ ...params, kind: params.task ? undefined : kind === "special" ? "treatment" : kind }, user),
      listUsers(),
      listProductCatalog(),
    ]);
  const displayedTasks = careData.tasks;
  const db = hasDatabase() ? await getDatabase() : null;
  const orderIds = displayedTasks.map(task => task.orderId).filter(Boolean);
  const orderCodes = displayedTasks.map(task => task.orderCode).filter(Boolean);
  const [channelMap, channelCodes, linkedOrders] = await Promise.all([
    loadSalesChannels(),
    db ? db.collection(collections.orders).distinct<string>("channel", { channel: { $type: "string", $ne: "" } }) : [],
    db && (orderIds.length || orderCodes.length) ? db.collection(collections.orders).find({
      $or: [{ id: { $in: orderIds } }, { code: { $in: orderCodes } }],
    }, { projection: { id: 1, code: 1, channel: 1, customerId: 1 } }).toArray() : [],
  ]);
  const orderChannels = new Map(linkedOrders.flatMap(order => [
    [JSON.stringify([order.customerId, order.id]), String(order.channel || "")] as const,
    [JSON.stringify([order.customerId, order.code]), String(order.channel || "")] as const,
  ]));
  const orderLabels = new Map(linkedOrders.map(order => [JSON.stringify([order.customerId, order.id]), order.code]));
  const holds = await openHealthHolds([...new Set(displayedTasks.flatMap(task => task.customerId && repurchaseSku(task) ? [task.customerId] : []))]);
  const taskIds = displayedTasks.map(task => task.id);
  const [taskActivities, completionHistory] = await Promise.all([
    getCareTaskActivities(taskIds, user),
    db && taskIds.length ? db.collection(collections.auditLogs).aggregate<{
      _id: string; entries: { action: string; userName: string; createdAt: string }[];
    }>([
      { $match: { entity: "care_task_completion", entityId: { $in: taskIds } } },
      { $group: { _id: "$entityId", entries: { $topN: {
        sortBy: { createdAt: -1 }, n: 5, output: { action: "$action", userName: "$userName", createdAt: "$createdAt" },
      } } } },
    ]).toArray() : [],
  ]);
  const completionByTask = new Map(completionHistory.map(row => [row._id, row.entries]));
  const historyTime = (value: string) => new Date(value).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  const employees = allUsers
    .filter((item) => item.active)
    .map((item) => ({ id: item.id, name: item.name }));
  const products = productCatalog.map((item) => item.name);
  const formEmployees = ["admin", "super_admin"].includes(user.role) ? employees : employees.filter(employee => employee.id === user.id);
  const canPreviewCleanup = canSeeAll(user) && !user.mustChangePassword;
  const cleanup = canPreviewCleanup && params.cleanup === "1"
    ? await previewCareCleanup({ owner: params.cleanupOwner, segment: params.cleanupSegment }) : null;
  const cleanupApproval = cleanup ? await (await getDatabase()).collection(collections.settings)
    .findOne({ id: `care_cleanup_${cleanup.revision}` }, { projection: { approvedBy: 1 } }) : null;
  const reactivation = canPreviewCleanup && params.reactivationPage ? await listCareReactivation(
    Math.min(100000, Math.max(1, Math.floor(Number(params.reactivationPage)) || 1)), 25, new Date(), owner || undefined) : null;
  const specialCare = !user.mustChangePassword && (params.specialCarePage || kind === "special") ? await listSpecialCare(owner || undefined,
    Math.min(100000, Math.max(1, Math.floor(Number(params.specialCarePage)) || 1)), 25) : null;
  const cleanupSize = 25;
  const cleanupPage = Math.min(Math.max(1, Math.ceil((cleanup?.changes.length ?? 0) / cleanupSize)),
    Math.max(1, Math.floor(Number(params.cleanupPage) || 1)));
  const cleanupLabels = { archive: "Đề xuất lưu trữ", reschedule: "Đề xuất dời hạn", review: "Cần rà lại" };
  return (
    <>
      <div className="page-heading compact care-page-heading">
        <div>
          <p className="eyebrow">CHĂM SÓC KHÁCH HÀNG</p>
          <h1>Lịch chăm sóc</h1>
          <p>Nhân viên: {owner || "Tất cả nhân viên"}</p>
          <p>CRM tự chuyển sang mốc chăm sóc tiếp theo khi qua ngày hẹn.</p>
        </div>
        <div className="page-actions">
          {user && ["admin", "super_admin"].includes(user.role) && <Link className="secondary-button" href="/customers">Nhập dữ liệu tại trang Khách hàng</Link>}
          {user && ["admin", "super_admin"].includes(user.role) && <><CareProgramManager /><CareOptionsButton /></>}
          {user && ["admin", "super_admin"].includes(user.role) && (
            <BulkCareButton products={products} employees={employees} />
          )}
          <LazyCreateButton kind="care" />
        </div>
      </div>
      <div className="care-tools-grid">
      {canPreviewCleanup && <section id="cleanup-preview" className="panel list-panel">
        <div className="panel-head"><h2>Xem trước dọn lịch quá hạn</h2>
          {!cleanup && <Link className="secondary-button" href={careLink({ cleanup: "1" }, "#cleanup-preview")}>Xem phương án</Link>}
          {cleanup && <Link className="secondary-button" href={`/care?${new URLSearchParams(Object.entries(params).filter(([key, value]) => Boolean(value) && key !== "cleanup") as [string, string][])}#cleanup-preview`}>Thu gọn</Link>}</div>
        {cleanup && <>
          <form className="panel-head" action="/care#cleanup-preview">
            <input type="hidden" name="cleanup" value="1" />
            {Object.entries(params).filter(([key, value]) => value && !["cleanup", "cleanupOwner", "cleanupSegment", "cleanupPage"].includes(key))
              .map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
            <label>Nhân viên <select name="cleanupOwner" defaultValue={params.cleanupOwner || ""}>
              <option value="">Tất cả</option><option>Chưa phân công</option>
              {employees.map(employee => <option key={employee.id}>{employee.name}</option>)}
            </select></label>
            <label>Nhóm khách <select name="cleanupSegment" defaultValue={params.cleanupSegment || ""}>
              <option value="">Tất cả</option>{cleanup.segments.map(segment => <option key={segment}>{segment}</option>)}
            </select></label>
            <button className="secondary-button">Áp dụng bộ lọc</button>
            <a className="secondary-button" href={`/api/care/cleanup-preview?${new URLSearchParams({
              owner: params.cleanupOwner || "", segment: params.cleanupSegment || "",
            })}`}>Xuất Excel đề xuất</a>
          </form>
          <div className="table-wrap"><table><tbody>
            <tr><th scope="row">Giữ nguyên · quá hạn tối đa 30 ngày</th><td>{cleanup.counts.keep}</td></tr>
            <tr><th scope="row">Đề xuất dời hạn · quá hạn trên 30 ngày và có mua trong 180 ngày</th><td>{cleanup.counts.reschedule}</td></tr>
            <tr><th scope="row">Đề xuất lưu trữ · quá hạn trên 30 ngày và không thấy đơn trong 180 ngày</th><td>{cleanup.counts.archive}</td></tr>
            <tr><th scope="row">Cần rà lại · thiếu hồ sơ khách</th><td>{cleanup.counts.review}</td></tr>
          </tbody></table></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Lịch</th><th>Khách</th><th>Hẹn ngày</th><th>Phụ trách</th><th>Đề xuất</th></tr></thead>
            <tbody>{cleanup.changes.slice((cleanupPage - 1) * cleanupSize, cleanupPage * cleanupSize).map(row =>
              <tr key={row.id}><td><Link href={`/care?task=${encodeURIComponent(row.id)}`}>{row.purpose || row.id}</Link></td>
                <td>{row.customer}</td><td>{row.day}</td><td>{row.owner}</td><td>{cleanupLabels[row.action]}</td></tr>)}
              {!cleanup.changes.length && <tr><td colSpan={5}>Không có lịch cần thay đổi hoặc rà lại theo bộ lọc.</td></tr>}
            </tbody>
          </table></div>
          <Pagination page={cleanupPage} size={cleanupSize} total={cleanup.changes.length} pathname="/care"
            params={{ ...params, cleanup: "1" }} pageKey="cleanupPage" anchor="#cleanup-preview" />
          <div className="panel-head"><p>Số liệu xem trước đến {cleanup.today}. Các lịch hiện tại chưa thay đổi.</p></div>
          <CareCleanupApproval revision={cleanup.revision} owner={params.cleanupOwner || ""} segment={params.cleanupSegment || ""}
            approvedBy={cleanupApproval?.approvedBy} canApply={canApplyCareCleanup(user)} changeCount={cleanup.counts.archive + cleanup.counts.reschedule} />
        </>}
      </section>}
      {canPreviewCleanup && <section id="care-reactivation" className="panel list-panel">
        <div className="panel-head"><h2>Khách hàng lưu trữ</h2>
          {!reactivation && <Link className="secondary-button" href={careLink({ reactivationPage: "1" }, "#care-reactivation")}>Xem danh sách</Link>}
          {reactivation && <Link className="secondary-button" href={`/care?${new URLSearchParams(Object.entries(params).filter(([key, value]) => Boolean(value) && key !== "reactivationPage") as [string, string][])}#care-reactivation`}>Thu gọn</Link>}
        </div>
        {reactivation && <>
          <div className="table-wrap"><table>
            <thead><tr><th>Khách hàng</th><th>Số điện thoại</th><th>Phụ trách</th><th>Ngày lưu trữ</th></tr></thead>
            <tbody>{reactivation.rows.map(row => <tr key={row._id}>
              <td><Link href={`/customers/${encodeURIComponent(row._id)}`}>{row.name}</Link></td>
              <td>{row.phone || "—"}</td><td>{row.owner || "Chưa phân công"}</td><td>{row.archivedAt.slice(0, 10).split("-").reverse().join("/")}</td>
            </tr>)}{!reactivation.total && <tr><td colSpan={4}>Chưa có khách hàng trong danh sách lưu trữ.</td></tr>}</tbody>
          </table></div>
          <Pagination page={reactivation.page} size={25} total={reactivation.total} pathname="/care" params={params} pageKey="reactivationPage" anchor="#care-reactivation" />
        </>}
      </section>}
      {!user.mustChangePassword && <section id="special-care" className="panel list-panel">
        <div className="panel-head"><h2>CSKH đặc biệt</h2>
          {!specialCare && <Link className="secondary-button" href={careLink({ kind: "special", specialCarePage: "1" }, "#special-care")}>Xem danh sách</Link>}
          {specialCare && <Link className="secondary-button" href={careLink({ specialCarePage: "", kind: "treatment" }, "#special-care")}>Thu gọn</Link>}
        </div>
        {specialCare && <>
          <div className="table-wrap"><table>
            <thead><tr><th>Khách hàng</th><th>SKU</th><th>Phụ trách</th><th>Ngày tạm ngưng</th></tr></thead>
            <tbody>{specialCare.rows.map(row => <tr key={`${row.customerId}-${row.sku}`}>
              <td>{hasPermission(user, "customers") ? <Link href={`/customers/${encodeURIComponent(row.customerId)}?tab=orders&cycles=1#sku-preview`}>{row.name}</Link> : row.name}</td>
              <td>{row.sku}</td><td>{row.owner || "Chưa phân công"}</td><td>{row.reportedOn.split("-").reverse().join("/")}</td>
            </tr>)}{!specialCare.total && <tr><td colSpan={4}>Chưa có liệu trình đang tạm ngưng để xử lý vấn đề.</td></tr>}</tbody>
          </table></div>
          <Pagination page={specialCare.page} size={25} total={specialCare.total} pathname="/care" params={params} pageKey="specialCarePage" anchor="#special-care" />
        </>}
      </section>}
      </div>
      <section className="calendar-summary">
        <article>
          <CalendarDays />
          <div>
            <strong>
              {
                careData.today.count
              }
            </strong>
            <span>Lịch còn mở đến hạn hôm nay · {careData.today.customers} khách</span>
          </div>
        </article>
        <article>
          <CheckCircle2 />
          <div>
            <strong>
              {careData.done.count}
            </strong>
            <span>Lịch đã hoàn thành theo bộ lọc ngày hẹn · {careData.done.customers} khách</span>
          </div>
        </article>
      </section>
      <nav className="filter-chips" aria-label="Loại lịch chăm sóc">
        {([["treatment", "Lịch liệu trình"], ["occasion", "Sự kiện / Ngày lễ"], ["special", "Lịch chăm sóc đặc biệt"]] as const).map(([key, label]) =>
          <Link key={key} className={`chip ${kind === key ? "active" : ""}`} aria-current={kind === key ? "page" : undefined}
            href={careLink({ kind: key, page: "", task: "", specialCarePage: key === "special" ? "1" : "" }, key === "special" ? "#special-care" : "#care-list")}>{label}</Link>)}
      </nav>
      {kind !== "special" && <section id="care-list" className="panel list-panel">
        <form className="list-toolbar" method="get">
          <input type="hidden" name="kind" value={kind} />
          <input name="q" type="search" aria-label="Tìm khách trong lịch chăm sóc" placeholder="Tên khách, số điện thoại" defaultValue={params.q} />
          <select name="channel" aria-label="Kênh mua" defaultValue={params.channel || ""}><option value="">Mọi kênh mua</option>
            {channelCodes.sort().map(code => <option key={code} value={code}>{salesChannelLabel(channelMap, code)}</option>)}
          </select>
          <label className="month-filter">Hoặc ngày hẹn cụ thể<input
            className="ghost-select"
            type="date"
            name="date"
            defaultValue={params.date}
            aria-label="Ngày hẹn cụ thể"
          /></label>
          <input type="hidden" name="careChannel" value={params.careChannel || ""} />
          <label className="month-filter">Từ ngày<input className="ghost-select" type="date" name="from" defaultValue={monthStart(params.from) || params.from} /></label>
          <label className="month-filter">Đến ngày<input className="ghost-select" type="date" name="to" defaultValue={monthEnd(params.to) || params.to} /></label>
          {user && ["admin", "super_admin"].includes(user.role) && (
            <select
              className="ghost-select"
              name="owner"
              defaultValue={params.owner || ""}
            >
              <option value="">Tất cả nhân viên</option>
              <option>Chưa phân công</option>
              {employees.map((employee) => (
                <option key={employee.id}>{employee.name}</option>
              ))}
            </select>
          )}
          <select
            className="ghost-select"
            name="status"
            defaultValue={params.status || ""}
          >
            <option value="">Mọi trạng thái</option>
            <option value="due">Đến hạn</option>
            <option value="done">Đã hoàn thành</option>
            <option value="missed">Bỏ lỡ</option>
          </select>
          <button className="secondary-button">Lọc nhiệm vụ</button>
          <MonthShortcuts activeMonth={activeMonth} resetPath={kind === "occasion" ? "/care?kind=occasion#care-list" : "/care#care-list"} />
        </form>
        <div className="care-list">
          {displayedTasks.map((item) => (
            <article key={item.id} className={`care-row ${item.status}`}>
              <div className="care-time">
                <strong>{careDate(item.dueAt).time}</strong>
                <span>{careDate(item.dueAt).date}</span>
              </div>
              <div className="care-line">
                <i />
              </div>
              <div className="care-body">
                <div>
                  <StatusPill status={item.status} />
                  {item.customerId ? <details className="care-row-details">
                    <summary>{item.title || item.purpose}</summary>
                    {taskActivities.filter(activity => activity.taskId === item.id).map(activity =>
                      <p key={activity.id}><strong>{careDate(activity.occurredAt).date} · {activity.result}</strong>{activity.note && ` · ${activity.note}`}</p>)}
                    <div className="page-actions">
                      {hasPermission(user, "customers") && <Link className="secondary-button" href={`/customers/${encodeURIComponent(item.customerId)}?tab=care`}>Xem hồ sơ</Link>}
                      {!isHealthHeld(item, holds) && <CreateActivityButton customerId={item.customerId} orders={[]} task={item} customer={{ id: item.customerId, name: item.customer, phone: item.phone, owner: item.owner }} employees={formEmployees.map(employee => employee.name)} products={productCatalog} />}
                      <CreateCareButton
                        customerId={item.customerId}
                        customers={[{ id: item.customerId, name: item.customer, phone: item.phone, owner: item.owner }]}
                        employees={formEmployees}
                        preset={{ orderId: item.orderId, channel: item.channel }}
                        loadOrdersOnDemand
                      />
                    </div>
                  </details> : <h3>{item.title || item.purpose}</h3>}
                  {item.title && <small>{item.purpose}</small>}
                  {careMilestoneLabel(item) && <p>{careMilestoneLabel(item)}</p>}
                  {(item.status === "done" || completionByTask.has(item.id)) && <details>
                    <summary>Lịch sử đối soát</summary>
                    {item.completedAt && <p>Thời điểm hoàn thành {historyTime(item.completedAt)}</p>}
                    <p>{taskActivities.some(activity => activity.taskId === item.id)
                      ? "Có nhật ký gắn với lịch" : "Chưa tìm thấy nhật ký gắn với lịch"}</p>
                    {completionByTask.get(item.id)?.map((event, index) => <p key={index}>
                      {historyTime(event.createdAt)} · {event.userName} · {event.action === "blocked"
                        ? "Chưa thể hoàn thành vì thiếu nhật ký" : "Đã hoàn thành lịch"}
                    </p>)}
                  </details>}
                  <p>
                    {item.customer} · {item.phone}
                    {item.orderCode || orderLabels.get(JSON.stringify([item.customerId, item.orderId]))
                      ? ` · Đơn ${item.orderCode || orderLabels.get(JSON.stringify([item.customerId, item.orderId]))}` : ""}
                    {` · Kênh mua: ${item.orderId || item.orderCode ? salesChannelLabel(channelMap,
                      orderChannels.get(JSON.stringify([item.customerId, item.orderId])) ||
                      orderChannels.get(JSON.stringify([item.customerId, item.orderCode])) || "") : "Chưa gắn đơn"}`}
                    {item.productName ? ` · ${item.productName}` : ""}
                    {item.recurrence && item.recurrence !== "none"
                      ? ` · ${recurrenceOptions[item.recurrence]}`
                      : ""}
                  </p>
                </div>
                <div className="care-meta">
                  <span>{item.channel}</span>
                  <span className="person">
                    {item.owner}
                  </span>
                  {item.status !== "done" && isHealthHeld(item, holds) ? <span>{healthHoldMessage}</span>
                    : <CareTaskActions task={item} employees={formEmployees} activityEmployees={formEmployees.map(employee => employee.name)} products={productCatalog} />}
                </div>
              </div>
            </article>
          ))}
          {!displayedTasks.length && <p className="no-data">Chưa có lịch phù hợp với bộ lọc.</p>}
        </div>
        <Pagination page={careData.page} size={careData.size} total={careData.total} pathname="/care" params={params} />
      </section>}
    </>
  );
}
