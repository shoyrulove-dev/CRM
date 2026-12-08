import Link from "next/link";
import {
  ArrowRight,
  CalendarCheck2,
  CircleDollarSign,
  Headphones,
  PhoneCall,
  ShoppingBag,
  Target,
  UsersRound,
} from "lucide-react";
import { money } from "@/lib/demo-data";
import { getDashboardCareWorkload, getDashboardData } from "@/lib/data-store";
import { hasPermission, roleLabel } from "@/lib/session";
import { getCurrentUser } from "@/lib/current-user";
import { monthEnd, validDay } from "@/lib/month-range";
import { reportDay } from "@/lib/report-filters";
export const dynamic = "force-dynamic";
export default async function Dashboard({ searchParams }: {
  searchParams: Promise<{ workload?: string; from?: string; to?: string }>;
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
  const [sourceData, workload] = await Promise.all([
    getDashboardData(user),
    showWorkload && user && validRange ? getDashboardCareWorkload(user, from, to) : [],
  ]);
  const data = {
    customers: canViewCustomers ? sourceData.customers : [],
    orders: canViewCustomers ? sourceData.orders : [],
    activities: canViewCare ? sourceData.activities : [],
  };
  const month = today.slice(0, 7);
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
                  <strong><Link className="dashboard-workload-link" href="/?workload=1#care-workload" aria-label={`Cần làm hôm nay: ${s.value} lịch. Xem chi tiết theo nhân viên`}>{s.value} <ArrowRight size={16} aria-hidden /></Link></strong>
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
            <div><h2>Công việc theo nhân viên</h2><p>Tỷ lệ hoàn thành tính theo ngày hẹn trong kỳ. Tổng đang chờ tính trên mọi ngày.</p></div>
            <Link href="/" className="secondary-button">Đóng chi tiết</Link>
          </div>
          <form action="/#care-workload" method="get" className="report-filter">
            <input type="hidden" name="workload" value="1" />
            <label>Từ ngày<input type="date" name="from" defaultValue={from} /></label>
            <label>Đến ngày<input type="date" name="to" defaultValue={to} /></label>
            <button className="primary-button">Áp dụng</button>
            <Link className="secondary-button" href="/?workload=1#care-workload">Hôm nay</Link>
            <Link className="secondary-button" href={`/?workload=1&from=${month}-01&to=${monthEnd(month)}#care-workload`}>Tháng này</Link>
            <Link className="secondary-button" href={`/?workload=1&from=${today.slice(0, 4)}-01-01&to=${today.slice(0, 4)}-12-31#care-workload`}>Năm nay</Link>
          </form>
          {!validRange ? <p className="dashboard-empty" role="alert">Chọn ngày hợp lệ. Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.</p> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Nhân viên</th><th>Chưa xử lý trong kỳ</th><th>Tổng đang chờ</th><th>Tỷ lệ hoàn thành trong kỳ</th></tr></thead>
              <tbody>
                {workload.map(row => <tr key={row.owner}>
                  <td>{row.owner}</td><td>{row.pendingInPeriod}</td><td>{row.totalPending}</td>
                  <td>{row.scheduled ? `${(100 * row.completed / row.scheduled).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}% (${row.completed}/${row.scheduled})` : "—"}</td>
                </tr>)}
                {!workload.length && <tr><td colSpan={4}>Chưa có lịch chăm sóc phù hợp.</td></tr>}
              </tbody>
            </table></div>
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
    </>
  );
}
