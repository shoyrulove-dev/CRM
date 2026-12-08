import { Search } from "lucide-react";
import Link from "next/link";
import { StatusPill } from "@/components/status-pill";
import { formatDate } from "@/lib/format-date";
import { money } from "@/lib/demo-data";
import { getCustomersPage } from "@/lib/data-store";
import { CreateCustomerButton } from "@/components/create-customer-button";
import { getCurrentUser } from "@/lib/current-user";
import { hasPermission } from "@/lib/session";
import { redirect } from "next/navigation";
import { listUsers } from "@/lib/users";
import { ExportCustomersButton } from "@/components/export-customers-button";
import { customerDateRange } from "@/lib/month-range";
import { CustomerLoyalty } from "@/components/customer-loyalty";
import { MonthShortcuts } from "@/components/month-shortcuts";
import { CustomerDataImport } from "@/components/customer-data-import";
import { customerActiveSkuSummary, customersBySkuDepletion } from "@/lib/customer-sku-preview";
import { customerPurchaseStats } from "@/lib/customer-purchase-stats";
import { customerAcquisitionLabels } from "@/lib/customer-acquisition-display";
import "../care-import.css";

export const dynamic = "force-dynamic";
export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    owner?: string;
    status?: string;
    page?: string;
    from?: string;
    to?: string;
    sort?: string;
    date?: string;
    sku?: string;
    purchases?: string;
    rfm?: string;
    depletion?: string;
  }>;
}) {
  const params = await searchParams;
  const user = await getCurrentUser();
  if (!hasPermission(user, "customers")) redirect("/");
  const employeesPromise =
    user && ["admin", "super_admin"].includes(user.role)
      ? listUsers().then(items => items.filter(item => item.active))
      : Promise.resolve([]);
  const range = customerDateRange(params.from, params.to, params.date);
  const fromDate = range.from;
  const toDate = range.to;
  const size = 20,
    requestedPage = Math.max(1, Number(params.page) || 1),
    result = await getCustomersPage(
      {
        search: params.q,
        sku: ["7", "14", "30", "past", "alert-30", "alert-60", "alert-90", "alert-120", "alert-180"].includes(params.depletion || "") ? undefined : params.sku,
        depletionCustomers: await customersBySkuDepletion(params.depletion, params.sku),
        purchases: params.purchases,
        rfm: params.rfm,
        owner: params.owner,
        status: params.status,
        from: fromDate,
        to: toDate,
        invalidDateRange: range.invalid || range.future,
        page: requestedPage,
        size,
        sort: params.sort,
      },
      user,
    ),
    totalPages = Math.max(1, Math.ceil(result.total / size)),
    page = result.page,
    customers = result.items,
    filteredRevenue = result.totalRevenue,
    filteredOrders = result.totalOrders;
  const employees = await employeesPromise;
  const ids = customers.map(customer => customer.id);
  const [purchaseStats, activeSkuSummary, acquisitionLabels] = await Promise.all([
    customerPurchaseStats(ids), customerActiveSkuSummary(ids), customerAcquisitionLabels(customers),
  ]);
  const query = (next: Record<string, string | number | undefined>) => {
    const result = new URLSearchParams();
    Object.entries({ ...params, ...next }).forEach(([key, value]) => {
      if (value) result.set(key, String(value));
    });
    return `?${result}`;
  };
  return (
    <>
      <div className="page-heading compact">
        <div>
          <p className="eyebrow">QUẢN LÝ KHÁCH HÀNG</p>
          <h1>Khách hàng</h1>
          <p>Theo dõi hồ sơ, lịch sử mua hàng và hành trình chăm sóc.</p>
        </div>
        <div className="page-actions">
          {user && ["admin", "super_admin"].includes(user.role) && <CustomerDataImport />}
          <CreateCustomerButton />
        </div>
      </div>
      <section className="customer-summary-strip">
        <div>
          <span>Khách hàng</span>
          <b>{result.total}</b>
        </div>
        <div>
          <span>Tổng đơn hàng</span>
          <b>{filteredOrders}</b>
        </div>
        <div>
          <span>Tổng doanh thu</span>
          <b>{money.format(filteredRevenue)}</b>
        </div>
      </section>
      <section className="panel list-panel">
        <form className="list-toolbar" method="get">
          <div className="search-box">
            <Search size={18} />
            <input
              name="q"
              defaultValue={params.q}
              placeholder="Tìm tên, số điện thoại, mã khách hàng..."
            />
          </div>
          <input className="ghost-select" name="sku" aria-label="SKU đã mua" placeholder="SKU đã mua" maxLength={120} defaultValue={params.sku} />
          <select className="ghost-select" name="depletion" aria-label="Ngày dự kiến dùng hết" defaultValue={params.depletion || ""}>
            <option value="">Mọi ngày dự kiến</option>
            <option value="7">Sắp hết trong 7 ngày</option><option value="14">Sắp hết trong 14 ngày</option>
            <option value="30">Sắp hết trong 30 ngày</option><option value="past">Đã quá ngày dự kiến hết</option>
            {[30, 60, 90, 120, 180].map(days => <option key={days} value={`alert-${days}`}>Cảnh báo quá hạn mức {days} ngày</option>)}
          </select>
          <select className="ghost-select" name="purchases" aria-label="Số đơn đã mua" defaultValue={params.purchases || ""}>
            <option value="">Mọi số đơn mua</option>
            <option value="1">1 đơn</option><option value="2">2 đơn</option><option value="3+">3 đơn trở lên</option>
          </select>
          <select className="ghost-select" name="rfm" aria-label="Nhóm RFM" defaultValue={params.rfm || ""}>
            <option value="">Mọi nhóm RFM</option>
            {["VIP", "Khách mới", "Trung thành", "Nguy cơ rời bỏ", "Đã rời bỏ", "Đang theo dõi"].map(group => <option key={group}>{group}</option>)}
          </select>
          <select
            className="ghost-select"
            name="owner"
            defaultValue={params.owner || ""}
          >
            <option value="">Tất cả nhân viên</option>
            {user && ["admin", "super_admin"].includes(user.role) && <option>Chưa phân công</option>}
            {employees.map((employee) => (
              <option key={employee.id}>{employee.name}</option>
            ))}
          </select>
          <label className="month-filter">Đơn gần nhất từ ngày<input className="ghost-select" type="date" name="from" defaultValue={fromDate} aria-label="Từ ngày" /></label>
          <label className="month-filter">Đến ngày<input className="ghost-select" type="date" name="to" defaultValue={range.requestedTo} aria-label="Đến ngày" /></label>
          <select className="ghost-select" name="sort" defaultValue={params.sort || "name"} aria-label="Sắp xếp khách hàng"><option value="name">Tên A–Z</option><option value="newest">Mua gần nhất</option><option value="oldest">Lâu chưa mua</option></select>
          <select
            className="ghost-select"
            name="status"
            defaultValue={params.status || ""}
          >
            <option value="">Mọi trạng thái</option>
            <option value="due">Cần chăm sóc</option>
            <option value="tracking">Đang theo dõi</option>
            <option value="none">Không có lịch</option>
          </select>
          <button className="secondary-button">Lọc</button>
          <MonthShortcuts resetPath="/customers" currentMonthThroughToday />
          {user && ["admin", "super_admin"].includes(user.role) && (
            <ExportCustomersButton
              query={{
                q: params.q,
                sku: params.sku,
                depletion: params.depletion,
                purchases: params.purchases,
                rfm: params.rfm,
                owner: params.owner,
                status: params.status,
                from: params.from,
                to: params.to,
                date: params.date,
              }}
            />
          )}
        </form>
        {range.invalid && <p className="form-error" role="alert">Chọn khoảng ngày hợp lệ. Ngày kết thúc phải bằng hoặc sau ngày bắt đầu.</p>}
        {!range.invalid && range.future && <p role="status">Khoảng lọc chưa tới, chưa có số liệu phát sinh.</p>}
        {!range.invalid && !range.future && range.truncated && <p role="status">Số liệu thực tế tính đến {toDate?.split("-").reverse().join("/")}.</p>}
        <div className="filter-chips">
          <Link
            className={`chip ${!params.status ? "active" : ""}`}
            href={query({ status: undefined, page: 1 })}
          >
            Tất cả <b>{result.allCount}</b>
          </Link>
          <Link
            className={`chip ${params.status === "due" ? "active" : ""}`}
            href={query({ status: "due", page: 1 })}
          >
            Cần chăm sóc{" "}
            <b>{result.dueCount}</b>
          </Link>
          <Link className={`chip ${params.status === "none" || params.status === "done" ? "active" : ""}`} href={query({ status: "none", page: 1 })}>
            Không có lịch <b>{result.noneCount}</b>
          </Link>
        </div>
        <div className="table-wrap customer-table">
          <table>
            <thead>
              <tr>
                <th>KHÁCH HÀNG</th>
                <th>PHÂN NHÓM</th>
                <th>NHÂN VIÊN</th>
                <th>ĐƠN HÀNG</th>
                <th>DOANH THU</th>
                <th>NGUỒN KHÁCH</th>
                <th>SKU ĐANG DÙNG DỰ KIẾN</th>
                <th>DỰ KIẾN HẾT GẦN NHẤT</th>
                <th>GIÁ TRỊ TB/ĐƠN</th>
                <th title="Giá trị mua lũy kế theo đơn đủ điều kiện báo cáo">LTV LŨY KẾ</th>
                <th>KHOẢNG CÁCH TB</th>
                <th>ĐƠN GẦN NHẤT</th>
                <th>LẦN CHĂM GẦN NHẤT</th>
                <th>LỊCH TIẾP THEO</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {customers.map((item) => (
                <tr key={item.id}>
                  <td>
                    <Link
                      href={`/customers/${item.id}`}
                      className="customer-cell customer-link"
                    >
                      <i>
                        {item.name
                          .split(" ")
                          .slice(-2)
                          .map((value) => value[0])
                          .join("")}
                      </i>
                      <span>
                        <strong>{item.name}</strong>
                        <CustomerLoyalty customer={item} />
                        <small>
                          {item.id} · {item.contactPhone || item.phone}
                        </small>
                      </span>
                    </Link>
                  </td>
                  <td>
                    <span className="segment">{item.segment}</span>
                    {item.rfmGroup && <small>RFM · {item.rfmGroup}</small>}
                    <small>{item.healthGoal}</small>
                  </td>
                  <td>
                    <span className="person">
                      <i>{(item.haravanEmployee || item.owner).slice(-2).toUpperCase()}</i>
                      {item.haravanEmployee || item.owner}
                    </span>
                    {item.haravanEmployee && item.owner !== item.haravanEmployee && item.owner !== "Chưa phân công" && <small>CRM: {item.owner}</small>}
                  </td>
                  <td>
                    <strong>{item.orders}</strong>
                  </td>
                  <td>
                    <strong>{money.format(item.revenue)}</strong>
                  </td>
                  <td>{acquisitionLabels.get(item.id) || "Chưa có dữ liệu"}</td>
                  <td>{activeSkuSummary.get(item.id)?.activeSkus || "—"}</td>
                  <td>{activeSkuSummary.get(item.id)?.nextDepletion?.split("-").reverse().join("/") || "—"}</td>
                  <td>{purchaseStats.has(item.id) ? money.format(purchaseStats.get(item.id)!.averageOrderValue) : "—"}</td>
                  <td>{purchaseStats.has(item.id) ? money.format(purchaseStats.get(item.id)!.lifetimeValue) : "—"}</td>
                  <td>{purchaseStats.get(item.id)?.averagePurchaseGap != null ? `${purchaseStats.get(item.id)!.averagePurchaseGap} ngày` : "—"}</td>
                  <td>
                    {item.lastOrder
                      ? new Date(
                          `${item.lastOrder}T00:00:00+07:00`,
                        ).toLocaleDateString("vi-VN", { timeZone: "Asia/Bangkok" })
                      : "—"}
                  </td>
                  <td>
                    {item.lastCare
                      ? new Date(item.lastCare).toLocaleString("vi-VN", {
                          timeZone: "Asia/Bangkok",
                          dateStyle: "short",
                          timeStyle: "short",
                        })
                      : "—"}
                  </td>
                  <td>
                    <strong>
                      {formatDate(item.nextCare)}
                    </strong>
                    {item.careStatus === "overdue" || item.careStatus === "due" ? <StatusPill status={item.careStatus} />
                      : <small>{item.careStatus === "tracking" ? "Đang theo dõi" : "Không có lịch"}</small>}
                  </td>
                  <td>
                    <Link
                      className="row-action detail-link"
                      href={`/customers/${item.id}`}
                    >
                      Xem
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="pagination">
          <span>
            Hiển thị {customers.length ? (page - 1) * size + 1 : 0}–
            {Math.min(page * size, result.total)} trên {result.total} khách hàng
          </span>
          <div>
            <Link
              className="secondary-button"
              href={query({ page: Math.max(1, page - 1) })}
            >
              ‹
            </Link>
            <span className="chip active">
              {page}/{totalPages}
            </span>
            <Link
              className="secondary-button"
              href={query({ page: Math.min(totalPages, page + 1) })}
            >
              ›
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
