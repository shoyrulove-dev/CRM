import {
  AlertTriangle,
  CalendarCheck2,
  CheckCircle2,
  ContactRound,
  ChevronDown,
  PhoneCall,
  ShoppingCart,
} from "lucide-react";
import { getReportData } from "@/lib/data-store";
import { money } from "@/lib/demo-data";
import { getCurrentUser } from "@/lib/current-user";
import { hasPermission } from "@/lib/session";
import { redirect } from "next/navigation";
import { ReportExportButton } from "@/components/report-export-button";
import { reportPeriod, reportInRange, reportQuickPeriods } from "@/lib/report-filters";
import { noPurchaseReasons } from "@/lib/care-outcome";
import { purchaseCohorts90, retentionMetrics } from "@/lib/retention-metrics";
import Link from "next/link";
import { careCoverage } from "@/lib/care-coverage";
import { Pagination } from "@/components/pagination";
import { creditedOrderRevenue, effectiveReportOrder, effectiveReportOrders, orderReportBlockReason, orderRevenueShares, reportSalesEligible } from "@/lib/order-report-adjustment";
import { OrderReportReconciliation } from "@/components/order-report-reconciliation";
import { MarketplaceOrderImport } from "@/components/marketplace-order-import";
import { canSeeAll } from "@/lib/session";
import { loadPurchaseHistory } from "@/lib/purchase-history";
import { classifyPurchases, type PurchaseClass } from "@/lib/customer-report-metrics";
import { reportDay } from "@/lib/report-filters";
import { loadSalesChannels, salesChannelKey, salesChannelLabel } from "@/lib/sales-channel-map";
import { collections } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { dayBounds } from "@/lib/month-range";
import { careOccasionName, careOccasions, isCareOccasion } from "@/lib/care-occasion";

export const dynamic = "force-dynamic";
const inRange = reportInRange;
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; owner?: string; channel?: string; orders?: string; page?: string; detail?: string; detailPage?: string; idle?: string; occasion?: string; product?: string; order?: string }>;
}) {
  const params = await searchParams, user = await getCurrentUser();
  if (!hasPermission(user, "reports")) redirect("/");
  const period = reportPeriod(params.from, params.to);
  if (!period) return <section className="panel"><h1>Khoảng ngày không hợp lệ</h1><p>Chọn ngày hợp lệ, từ ngày không sau đến ngày.</p></section>;
  const { from, to, previousFrom, previousTo } = period;
  const showOrders = params.orders === "1";
  const [data, channelMap] = await Promise.all([
    getReportData(user, { summary: true, purchaseReport: true, includeOrderCodes: showOrders, sections: ["customers", "tasks", "activities", "orders", ...(hasPermission(user, "tickets") ? ["tickets" as const] : [])] }),
    loadSalesChannels(),
  ]);
  const sourceOrders = data.orders;
  data.orders = effectiveReportOrders(sourceOrders);
  const history = await loadPurchaseHistory(data.orders.map(order => order.customerId).filter(Boolean));
  data.orders = data.orders.map(order => {
    const first = history.get(order.customerId);
    return first && first.day < order.orderDate.slice(0, 10) ? { ...order, purchaseType: "Mua lại" } : order;
  });
  const employees = Array.from(
    new Set(
      [
        ...data.customers.map((item) => item.owner),
        ...data.tasks.map((item) => item.owner),
        ...data.activities.map((item) => item.employee),
        ...data.orders.flatMap((item) => [item.owner, ...orderRevenueShares(item).map(share => share.employee)]),
      ].filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b, "vi"));
  const selectedEmployee = !user || ["admin", "super_admin"].includes(user.role) ? params.owner : user.name;
  const refusalRows = canSeeAll(user) && hasDatabase() ? await (await getDatabase()).collection(collections.auditLogs)
    .aggregate<{ _id: string; count: number }>([
      { $match: { entity: "customer_contact_preference", createdAt: { $gte: dayBounds(from)!.$gte, $lte: dayBounds(to)!.$lte },
        ...(selectedEmployee ? { userName: selectedEmployee } : {}) } },
      { $sort: { createdAt: -1, _id: -1 } },
      { $group: { _id: "$entityId", reason: { $first: { $ifNull: ["$after.reason", { $cond: ["$after.doNotContact", "all", "normal"] }] } } } },
      { $match: { reason: { $in: ["zalo-only", "all"] } } },
      { $group: { _id: "$reason", count: { $sum: 1 } } },
    ]).toArray() : [];
  const refusalCounts = new Map(refusalRows.map(row => [row._id, row.count]));
  const employeeMatches = (value: string) => !selectedEmployee || value === selectedEmployee;
  const occasionStats = new Map<string, { owner: string; occasion: string; done: number; missed: number }>();
  if (canSeeAll(user)) for (const task of data.tasks) {
    if (!isCareOccasion(task) || (task.status !== "done" && task.status !== "missed") ||
      !employeeMatches(task.owner) || !inRange(task.dueAt, from, to)) continue;
    const occasion = careOccasionName(task);
    if (params.occasion && occasion !== params.occasion) continue;
    const key = JSON.stringify([task.owner, occasion]);
    const row = occasionStats.get(key) ?? { owner: task.owner || "Chưa phân công", occasion, done: 0, missed: 0 };
    row[task.status]++;
    occasionStats.set(key, row);
  }
  const orderChannels = [...new Set([...data.orders.map(item => item.channel), ...sourceOrders.map(item => item.channel), params.channel].filter((value): value is string => Boolean(value)))].sort();
  const unmappedChannels = new Set(orderChannels.filter(channel => !channelMap.has(salesChannelKey(channel))));
  const selectedSku = (params.product || "").trim().toUpperCase().slice(0, 100);
  const skuOptions = new Map(data.orders.flatMap(order => (order.products || []).filter(line => line.sku?.trim())
    .map(line => [line.sku.trim().toUpperCase(), line.name] as const)));
  if (selectedSku && !skuOptions.has(selectedSku)) skuOptions.set(selectedSku, selectedSku);
  const productMatches = (order: Pick<typeof data.orders[number], "products">) =>
    !selectedSku || order.products?.some(line => line.sku?.trim().toUpperCase() === selectedSku);
  const orderMatches = (item: Pick<typeof data.orders[number], "owner" | "channel" | "products">) =>
    productMatches(item) &&
    (!selectedEmployee || item.owner === selectedEmployee) && (!params.channel || item.channel === params.channel);
  const activities = data.activities.filter(
      (item) =>
        inRange(item.occurredAt, from, to) &&
        employeeMatches(item.employee),
    ),
    previousActivities = data.activities.filter((item) =>
      inRange(item.occurredAt, previousFrom, previousTo) && employeeMatches(item.employee),
    );
  const orders = data.orders.filter((item) =>
      inRange(item.orderDate, from, to) && orderMatches(item),
    ),
    previousOrders = data.orders.filter((item) =>
      inRange(item.orderDate, previousFrom, previousTo) && orderMatches(item),
    );
  const tasks = data.tasks.filter((item) => !isCareOccasion(item) && ["due", "overdue", "done"].includes(item.status) && inRange(item.dueAt, from, to) && employeeMatches(item.owner));
  const currentDay = reportDay(new Date().toISOString());
  const lastCareByEmployee = new Map<string, string>();
  for (const activity of data.activities) {
    const day = reportDay(activity.occurredAt);
    if (day && day <= currentDay && day > (lastCareByEmployee.get(activity.employee) ?? ""))
      lastCareByEmployee.set(activity.employee, day);
  }
  const healthCases = data.tickets.filter(ticket => ticket.health && inRange(ticket.createdAt, from, to) && employeeMatches(ticket.owner));
  const healthGroups = new Map<string, { sku: string; lot: string; month: string; count: number }>();
  for (const ticket of healthCases) {
    const sku = ticket.health!.sku, lot = ticket.health!.lot || "Chưa rõ", month = reportDay(ticket.createdAt).slice(0, 7);
    const key = JSON.stringify([sku, lot, month]);
    const row = healthGroups.get(key) ?? { sku, lot, month, count: 0 };
    row.count++;
    healthGroups.set(key, row);
  }
  const rows = employees.filter(employeeMatches).map((name) => {
    const care = activities.filter((item) => item.employee === name),
      contacted = care.filter(
        (item) => item.contactStatus === "Liên lạc được",
      ).length,
      buy = care.filter((item) => item.result.includes("Mua lại")).length,
      appointments = care.filter((item) =>
        item.result.includes("Hẹn mua"),
      ).length,
      reminders = care.filter((item) => item.purpose.includes("Nhắc tái mua")),
      assigned = tasks.filter((item) => item.owner === name),
      satisfaction = care.flatMap((item) =>
        item.satisfaction ? [item.satisfaction] : [],
      );
    return {
      name,
      care: care.length,
      customers: new Set(care.map((item) => item.customerId)).size,
      contacted,
      contactRate: care.length ? contacted / care.length : 0,
      buy,
      appointments,
      closeRate: care.length ? (buy + appointments) / care.length : 0,
      reminders: reminders.length,
      timely: reminders.filter((item) => item.repurchaseTimely).length,
      adverse: healthCases.filter(ticket => ticket.owner === name).length,
      satisfaction: satisfaction.length
        ? satisfaction.reduce((a, b) => a + b, 0) / satisfaction.length
        : 0,
      done: assigned.filter((item) => item.status === "done").length,
      outsideSchedule: care.filter(item => !item.taskId).length,
      lastCare: lastCareByEmployee.get(name),
      onTimeRate: assigned.length ? assigned.filter(item => {
        const completed = item.completedAt && reportDay(item.completedAt);
        return item.status === "done" && completed && completed <= reportDay(item.dueAt);
      }).length / assigned.length : null,
      tasks: assigned.length,
      coverage: careCoverage(assigned, care),
    };
  });
  const repurchaseRevenue = orders
      .filter(
        (item) => item.purchaseType === "Mua lại" && item.status === "Mua hàng",
      )
      .reduce((sum, item) => sum + item.total, 0),
    previousRevenue = previousOrders
      .filter(
        (item) => item.purchaseType === "Mua lại" && item.status === "Mua hàng",
      )
      .reduce((sum, item) => sum + item.total, 0);
  const contactedActivities = activities.filter(item => item.contactStatus === "Liên lạc được");
  const caredCustomerCount = new Set(activities.map(item => item.customerId).filter(Boolean)).size;
  const contactedCustomerCount = new Set(contactedActivities.map(item => item.customerId).filter(Boolean)).size;
  const contactRate = activities.length ? contactedActivities.length / activities.length : 0;
  const purchasedOrders = orders.filter((item) => item.status === "Mua hàng");
  const salesByChannel = new Map<string, { count: number; revenue: number }>();
  for (const order of data.orders) {
    if (!productMatches(order) || order.status !== "Mua hàng" || !inRange(order.orderDate, from, to) || (params.channel && order.channel !== params.channel)) continue;
    const revenue = creditedOrderRevenue(order, selectedEmployee);
    const primary = !selectedEmployee || order.owner === selectedEmployee;
    if (!primary && !revenue) continue;
    const channel = order.channel || "Chưa rõ";
    const row = salesByChannel.get(channel) ?? { count: 0, revenue: 0 };
    if (primary) row.count++;
    row.revenue += revenue;
    salesByChannel.set(channel, row);
  }
  const channelColors = ["#18344c", "#28736a", "#c39e44", "#57788b", "#986d45", "#827b9c"];
  const orderCounts = [...salesByChannel].filter(([, row]) => row.revenue > 0).sort((a, b) => b[1].revenue - a[1].revenue);
  const totalChannelOrders = orderCounts.reduce((sum, [, row]) => sum + row.count, 0);
  const channelRevenue = orderCounts.reduce((sum, [, row]) => sum + row.revenue, 0);
  let arcStart = 0;
  const orderArcs = orderCounts.map(([channel, row], i) => {
    const start = arcStart;
    arcStart += row.revenue / channelRevenue * 100;
    return { channel, revenue: row.revenue, color: channelColors[i % channelColors.length], start, end: arcStart };
  });
  const chartCareMax = Math.max(1, ...rows.map(row => row.coverage.due));
  const detailOrders = showOrders ? sourceOrders.filter(item => {
    if (params.order && item.code !== params.order) return false;
    const effective = effectiveReportOrder(item);
    if (!orderMatches(effective) && !(canSeeAll(user) && orderMatches(item))) return false;
    return (!item.reportAdjustment?.excluded && reportSalesEligible(item) && effective.status === "Mua hàng" && inRange(effective.orderDate, from, to)) ||
      (canSeeAll(user) && Boolean(item.haravanId) && (inRange(item.orderDate, from, to) || inRange(effective.orderDate, from, to)));
  }).sort((a, b) => b.orderDate.localeCompare(a.orderDate) || (a.code || "").localeCompare(b.code || "")) : [];
  const orderSize = 25;
  const orderPage = Math.min(Math.max(1, Math.floor(Number(params.page) || 1)), Math.max(1, Math.ceil(detailOrders.length / orderSize)));
  const reportParams = { from, to, ...(params.owner ? { owner: params.owner } : {}), ...(params.channel ? { channel: params.channel } : {}), ...(selectedSku ? { product: selectedSku } : {}) };
  const orderParams = { ...reportParams, orders: "1", ...(params.order ? { order: params.order } : {}) };
  const orderLink = new URLSearchParams(orderParams);
  const seenProducts = new Map<string, Set<string>>();
  const classifications = classifyPurchases(data.orders, history).map(row => {
    const { order } = row;
    if (!order.customerId) return row;
    const seen = seenProducts.get(order.customerId) ?? new Set<string>();
    const baseline = history.get(order.customerId);
    if (baseline && baseline.day < reportDay(order.orderDate)) {
      for (const sku of baseline.skus) seen.add(sku.trim().toUpperCase());
    }
    const codes = (order.products ?? []).map(line => line.sku?.trim().toUpperCase());
    const matched = codes.filter(sku => sku && seen.has(sku)).length;
    const kind: PurchaseClass = row.repeat && codes.length && codes.every(Boolean) && matched === codes.length ? "old"
      : row.kind !== "unknown" && matched > 0 && matched < codes.length ? "mixed" : row.kind;
    for (const sku of codes) if (sku) seen.add(sku);
    seenProducts.set(order.customerId, seen);
    return { ...row, kind };
  });
  const salesDetails = classifications.filter(({ order }) => productMatches(order) && inRange(order.orderDate, from, to) &&
    (!params.channel || order.channel === params.channel) &&
    (!selectedEmployee || orderRevenueShares(order).some(share => share.employee === selectedEmployee)));
  const revenueGroups: [string, string, PurchaseClass?][] = [
    ["total", "Tổng doanh thu"],
    ["old", "Doanh thu khách cũ mua sản phẩm cũ", "old"],
    ["different", "Doanh thu khách cũ mua sản phẩm mới", "different"],
    ["mixed", "Doanh thu đơn mua cả sản phẩm cũ và mới", "mixed"],
    ["new", "Doanh thu đơn đầu tiên ghi nhận", "new"],
    ["unknown", "Doanh thu chưa đủ dữ liệu phân loại", "unknown"],
  ];
  const customerNames = new Map(data.customers.map(customer => [customer.id, customer.name]));
  const today = reportDay(new Date().toISOString());
  const asOf = to < today ? to : today;
  const cohorts = purchaseCohorts90(data.orders, history, asOf, orderMatches).slice(0, 12);
  const idle = Math.max(1, Math.min(3650, Math.floor(Number(params.idle) || 30)));
  const products = new Map<string, { customer: string; sku: string; name: string; last: string; value: number }>();
  if (params.detail === "ltv" || params.detail === "idle") {
    for (const { order } of classifications) {
      if (!order.customerId || !orderMatches(order) || !inRange(order.orderDate, undefined, asOf)) continue;
      for (const line of order.products ?? []) {
        const sku = line.sku?.trim().toUpperCase();
        if (!sku || (selectedSku && sku !== selectedSku)) continue;
        const key = JSON.stringify([order.customerId, sku]);
        const day = reportDay(order.orderDate);
        const row = products.get(key) ?? { customer: order.customerId, sku, name: line.name, last: day, value: 0 };
        if (day > row.last) row.last = day;
        row.value += (line.unitPrice ?? 0) * (line.quantity ?? 0) - (line.discount ?? 0);
        products.set(key, row);
      }
    }
  }
  const detailHref = (detail: string, detailPage = 1) =>
    `/reports?${new URLSearchParams({ ...reportParams, detail, detailPage: String(detailPage), idle: String(idle) })}#overview-details`;
  const revenueBreakdown = revenueGroups.slice(1).map(([key, label, kind]) => ({
    key, label, total: salesDetails.reduce((sum, row) => sum + (row.kind === kind ? creditedOrderRevenue(row.order, selectedEmployee) : 0), 0),
  }));
  const breakdownTotal = revenueBreakdown.reduce((sum, row) => sum + row.total, 0);
  const activeGroup = revenueGroups.find(([key]) => key === params.detail);
  const productRows = [...products.values()].map(row => ({ ...row, days: (Date.parse(asOf) - Date.parse(row.last)) / 86400000 }))
    .filter(row => params.detail !== "idle" || row.days >= idle)
    .sort((a, b) => params.detail === "idle" ? b.days - a.days : b.value - a.value);
  const detailRows = activeGroup ? salesDetails.filter(row => !activeGroup[2] || row.kind === activeGroup[2])
    .sort((a, b) => b.order.orderDate.localeCompare(a.order.orderDate))
    .map(({ order }) => [order.code, customerNames.get(order.customerId) || order.customerId, reportDay(order.orderDate), money.format(creditedOrderRevenue(order, selectedEmployee))])
    : productRows.map(row => [customerNames.get(row.customer) || row.customer, `${row.name} · ${row.sku}`, row.last, `${row.days} ngày`, money.format(row.value)]);
  const maxDetailPage = Math.max(1, Math.ceil(detailRows.length / 25));
  const detailPage = Math.min(maxDetailPage, Math.max(1, Math.floor(Number(params.detailPage) || 1)));
  const { customersWithOrders, multiBuyers, cumulativeBuyers, cumulativeRepeat } = retentionMetrics(data.orders.filter(orderMatches), from, to);
  const previousBuyers = new Set(data.orders.filter(order => order.status === "Mua hàng" && reportDay(order.orderDate) < from)
    .map(order => order.customerId).filter(Boolean));
  const currentBuyers = new Set(purchasedOrders.map(order => order.customerId).filter(Boolean));
  const returningBuyers = [...currentBuyers].filter(id => previousBuyers.has(id) || (history.get(id)?.day || from) < from).length;
  const dueForRepurchase = activities.filter(
      (item) => item.productEndDate && inRange(item.productEndDate, from, to),
    ).length,
    reminderTasks = tasks.filter(item => item.skuCareStep === "B3" && reportDay(item.dueAt) <= reportDay(new Date().toISOString())),
    timelyReminders = reminderTasks.filter(item => {
      if (item.status !== "done" || !item.completedAt || !item.skuCareItems?.length) return false;
      const completed = Date.parse(reportDay(item.completedAt));
      const firstEnd = Math.min(...item.skuCareItems.map(row => Date.parse(row.endsOn)));
      return completed >= firstEnd - 10 * 86400000 && completed <= firstEnd;
    }).length,
    totalReminders = reminderTasks.length;
  const taskCompletion = tasks.length
      ? tasks.filter((item) => item.status === "done").length / tasks.length
      : 0,
    timelyRate = totalReminders ? timelyReminders / totalReminders : 0;
  const channels = ["Gọi điện", "Zalo", "Facebook", "SMS", "Trực tiếp"].map(
    (channel) => {
      const items = activities.filter((item) => item.channel === channel),
        contacted = items.filter(
          (item) => item.contactStatus === "Liên lạc được",
        ).length,
        closed = items.filter(
          (item) =>
            item.result.includes("Mua lại") || item.result.includes("Hẹn mua"),
        ).length;
      return {
        channel,
        total: items.length,
        contacted,
        closed,
        contactRate: items.length ? contacted / items.length : 0,
        closeRate: items.length ? closed / items.length : 0,
      };
    },
  );
  const channelTotals = channels.reduce((sum, item) => ({
    visits: sum.visits + item.total, contacted: sum.contacted + item.contacted, closed: sum.closed + item.closed,
  }), { visits: 0, contacted: 0, closed: 0 });
  const matureCohorts = cohorts.filter(([, row]) => row.mature);
  const matureBuyers = matureCohorts.reduce((sum, [, row]) => sum + row.buyers, 0);
  const matureRepeats = matureCohorts.reduce((sum, [, row]) => sum + row.repeated, 0);
  const metric = (
    label: string,
    current: number,
    previous: number,
    format = (value: number) => String(value),
  ) => (
    <tr>
      <td>{label}</td>
      <td>
        <strong>{format(current)}</strong>
      </td>
      <td>{format(previous)}</td>
      <td className={current >= previous ? "green-text" : "danger-text"}>
        {current >= previous ? "+" : ""}
        {format(current - previous)}
      </td>
    </tr>
  );
  return (
    <>
      <div className="page-heading compact">
        <div>
          <p className="eyebrow">PHÂN TÍCH HIỆU QUẢ</p>
          <h1>Báo cáo tổng quan</h1>
          <p>
            {new Date(from).toLocaleDateString("vi-VN")} đến{" "}
            {new Date(to).toLocaleDateString("vi-VN")} · so sánh với kỳ liền
            trước
          </p>
        </div>
        <div className="page-actions">
          <Link className="secondary-button" href={`/reports/customer-insights?${new URLSearchParams(reportParams)}`}>Báo cáo khách và sản phẩm</Link>
          <ReportExportButton {...reportParams} />
        </div>
      </div>
      <form className="panel report-filter" method="get">
        <label>
          Từ ngày
          <input type="date" name="from" defaultValue={from} />
        </label>
        {user && ["admin", "super_admin"].includes(user.role) && (
          <label>
            Nhân viên
            <select name="owner" defaultValue={params.owner || ""}>
              <option value="">Tất cả nhân viên</option>
              {employees.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          Đến ngày
          <input type="date" name="to" defaultValue={to} />
        </label>
        <label>Kênh đơn hàng<select name="channel" defaultValue={params.channel || ""}><option value="">Tất cả kênh</option>
          {orderChannels.map(channel => <option key={channel} value={channel}>{salesChannelLabel(channelMap, channel)}</option>)}</select></label>
        <label>Sản phẩm<select name="product" defaultValue={selectedSku}>
          <option value="">Tất cả sản phẩm</option>
          {[...skuOptions].sort(([a], [b]) => a.localeCompare(b, "vi", { numeric: true })).map(([sku, name]) =>
            <option key={sku} value={sku}>{sku} · {name}</option>)}
        </select></label>
        {showOrders && <input type="hidden" name="orders" value="1" />}
        <button className="primary-button">Áp dụng</button>
        {reportQuickPeriods().map(period => <Link key={period.label} className="secondary-button"
          href={`/reports?${new URLSearchParams({ ...reportParams, from: period.from, to: period.to })}`}>{period.label}</Link>)}
      </form>
      <section className="report-kpis">
        <article>
          <ContactRound />
          <div>
            <span>Khách có nhật ký chăm sóc</span>
            <strong>{caredCustomerCount}</strong>
            <small>{activities.length} lượt chăm sóc</small>
          </div>
        </article>
        <article>
          <PhoneCall />
          <div>
            <span>Khách liên lạc được</span>
            <strong>{contactedCustomerCount}</strong>
            <small>{(contactRate * 100).toFixed(1)}% lượt chăm liên lạc được</small>
          </div>
        </article>
        <article>
          <ShoppingCart />
          <div>
            <span>Doanh thu mua lại</span>
            <strong>{money.format(repurchaseRevenue)}</strong>
          </div>
        </article>
        <article>
          <AlertTriangle />
          <div>
            <span>Phản ứng bất thường</span>
            <strong>
              {healthCases.length}
            </strong>
          </div>
        </article>
      </section>
      <div className="report-grid">
        <div className="report-overview-column">
          <details className="panel" open>
            <summary className="panel-head"><strong>Doanh thu và mua lại &amp; Đơn mua theo kênh</strong></summary>
            <div className="report-sales-grid">
              <section>
                <div className="panel-head"><div><strong>Doanh thu và mua lại</strong><p><Link className="report-detail-link" href={detailHref(revenueGroups[0][0])}>Tổng doanh thu {money.format(breakdownTotal)} <ChevronDown size={16} aria-hidden="true" /></Link></p></div></div>
                <ul className="report-bars">
                  {revenueBreakdown.map(row => <li key={row.key}>
                    <span>{row.label}</span>
                    <meter min={0} max={Math.max(1, breakdownTotal)} value={Math.max(0, row.total)} aria-label={row.label} />
                    <strong><Link className="report-detail-link" href={detailHref(row.key)} aria-label={`Xem chi tiết ${row.label}`}>{money.format(row.total)} <ChevronDown size={16} aria-hidden="true" /></Link></strong>
                  </li>)}
                </ul>
              </section>
              <section>
                {orderArcs.length > 0 && <div className="report-channel-share">
                  <div className="report-donut" aria-hidden="true" style={{ background: `conic-gradient(${orderArcs.map(arc => `${arc.color} ${arc.start}% ${arc.end}%`).join(",")})` }}><b>{totalChannelOrders} đơn</b></div>
                  <div><strong>Tỷ trọng doanh số theo kênh</strong><ul>
                    {orderArcs.map(arc => <li key={arc.channel}><i style={{ backgroundColor: arc.color }} />{salesChannelLabel(channelMap, arc.channel)} · {money.format(arc.revenue)} · {(100 * arc.revenue / channelRevenue).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%</li>)}
                  </ul></div>
                </div>}
                {!orderArcs.length && <div className="panel-head"><p>Chưa có doanh số theo kênh trong kỳ.</p></div>}
              </section>
            </div>
            <div id="overview-details">
              <div className="panel-head page-actions">
                <Link href={detailHref("idle")}>Xem c?nh b?o ch?a mua l?i</Link>
                <Link href={detailHref("ltv")}>Xem LTV</Link>
              </div>
              {(activeGroup || params.detail === "idle" || params.detail === "ltv") && <>
                <div className="panel-head"><div><h3>{activeGroup?.[1] || (params.detail === "idle" ? "Khách chưa mua lại theo sản phẩm" : "LTV theo khách và sản phẩm")}</h3>
                  {!activeGroup && <p>Tính đến {asOf}, theo SKU và lịch sử đơn trong CRM. LTV trừ giảm giá từng dòng sản phẩm.</p>}
                </div><Link href={`/reports?${new URLSearchParams(reportParams)}#overview-details`}>Thu gọn</Link></div>
                {params.detail === "idle" && <form className="panel-head" action="/reports#overview-details">
                  {Object.entries(reportParams).map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
                  <input type="hidden" name="detail" value="idle" />
                  <label>Số ngày chưa mua <input name="idle" type="number" min="1" max="3650" defaultValue={idle} required /></label>
                  <button className="secondary-button">Áp dụng</button>
                </form>}
                <div className="table-wrap"><table>
                  <thead><tr>{(activeGroup ? ["Mã đơn", "Khách hàng", "Ngày tính", "Doanh thu"] : ["Khách hàng", "Sản phẩm", "Mua gần nhất", "Chưa mua", "LTV"]).map(label => <th key={label}>{label}</th>)}</tr></thead>
                  <tbody>{detailRows.slice((detailPage - 1) * 25, detailPage * 25).map((row, index) =>
                    <tr key={index}>{row.map((value, column) => <td key={column}>{value}</td>)}</tr>)}
                    {!detailRows.length && <tr><td colSpan={activeGroup ? 4 : 5}>Không có dữ liệu phù hợp.</td></tr>}
                  </tbody>
                </table></div>
                {maxDetailPage > 1 && <div className="panel-head">
                  {detailPage > 1 && <Link href={detailHref(params.detail!, detailPage - 1)}>Trang trước</Link>}
                  <span>Trang {detailPage}/{maxDetailPage}</span>
                  {detailPage < maxDetailPage && <Link href={detailHref(params.detail!, detailPage + 1)}>Trang sau</Link>}
                </div>}
              </>}
            </div>
          </details>
          <details className="panel list-panel">
            <summary className="panel-head">Tỷ lệ khách tái mua trong 90 ngày</summary>
            <div className="panel-head"><p>Nhóm khách theo tháng mua lần đầu ghi nhận trong CRM. Tính đến {asOf}. Bộ lọc nhân viên và kênh áp dụng theo đơn đầu tiên có trong báo cáo.</p></div>
            <div className="table-wrap"><table>
              <thead><tr><th>Tháng mua đầu</th><th>Khách mua đầu</th><th>Khách mua lại trong 90 ngày</th><th>Tỷ lệ</th></tr></thead>
              <tbody>{cohorts.map(([month, row]) => <tr key={month}><td>{month}</td><td>{row.buyers}</td>
                <td>{row.mature ? row.repeated : "—"}</td>
                <td>{row.mature ? `${(100 * row.repeated / row.buyers).toFixed(1)}%` : "Chưa đủ 90 ngày"}</td></tr>)}
                {!cohorts.length && <tr><td colSpan={4}>Chưa có dữ liệu phù hợp.</td></tr>}
              </tbody>
              <tfoot className="report-total"><tr><th scope="row">Tổng cộng</th>
                <td>{cohorts.reduce((sum, [, row]) => sum + row.buyers, 0)}</td><td>{matureRepeats}</td>
                <td>{matureBuyers ? `${(100 * matureRepeats / matureBuyers).toFixed(1)}%` : "—"}</td></tr></tfoot>
            </table></div>
          </details>
        </div>
        <details className="panel" open>
          <summary className="panel-head"><strong>Kết quả chăm sóc theo nhân viên</strong></summary>
          <div className="panel-head"><p>Khách cần chăm, khách đã chăm trong kỳ và tỷ lệ chốt.</p></div>
          <ul className="report-bars">
            {rows.filter(row => row.coverage.due || row.care).map(row => <li key={row.name}>
              <span>{row.name}</span>
              <div className="report-employee-bars">
                <meter min={0} max={chartCareMax} value={row.coverage.due} aria-label="Khách cần chăm" />
                <meter min={0} max={chartCareMax} value={row.coverage.reached} aria-label="Khách đã chăm" />
              </div>
              <strong>{row.coverage.reached}/{row.coverage.due} · Chốt {(row.closeRate * 100).toFixed(1)}%</strong>
            </li>)}
          </ul>
          {!rows.some(row => row.care) && <div className="panel-head"><p>Chưa có lượt chăm sóc trong kỳ.</p></div>}
          {selectedSku && <div className="panel-head"><p>Bộ lọc sản phẩm chỉ áp dụng cho chỉ số đơn hàng.</p></div>}
          <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>NHÂN VIÊN</th>
                <th>KHÁCH CẦN CHĂM</th>
                <th>LƯỢT CHĂM</th>
                <th>SỐ KHÁCH</th>
                <th>ĐÃ CHĂM / CẦN CHĂM</th>
                <th>HOÀN THÀNH ĐÚNG HẠN</th>
                <th>CHĂM NGOÀI LỊCH</th>
                <th>CHĂM GẦN NHẤT</th>
                <th>LIÊN LẠC</th>
                <th>TỶ LỆ</th>
                <th>MUA LẠI</th>
                <th>HẸN MUA</th>
                <th>TỶ LỆ CHỐT</th>
                <th>NHẮC TÁI MUA</th>
                <th>ĐÚNG LÚC</th>
                <th>BẤT THƯỜNG</th>
                <th>HÀI LÒNG</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.name}>
                  <td>
                    <strong>{row.name}</strong>
                  </td>
                  <td>{row.coverage.due}</td>
                  <td>{row.care}</td>
                  <td>{row.customers}</td>
                  <td>{row.coverage.rate === null ? "—" : `${row.coverage.reached}/${row.coverage.due} (${(row.coverage.rate * 100).toFixed(1)}%)`}</td>
                  <td>{row.onTimeRate === null ? "—" : `${(row.onTimeRate * 100).toFixed(1)}%`}</td>
                  <td>{row.outsideSchedule}</td>
                  <td>{row.lastCare?.split("-").reverse().join("/") || "—"}</td>
                  <td>{row.contacted}</td>
                  <td>{(row.contactRate * 100).toFixed(1)}%</td>
                  <td>{row.buy}</td>
                  <td>{row.appointments}</td>
                  <td>{(row.closeRate * 100).toFixed(1)}%</td>
                  <td>{row.reminders}</td>
                  <td>{row.timely}</td>
                  <td className={row.adverse ? "danger-text" : ""}>
                    {row.adverse}
                  </td>
                  <td>
                    {row.satisfaction
                      ? `${row.satisfaction.toFixed(1)} / 5`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="report-total"><tr>
              <th scope="row">Tổng cộng</th>
              <td>{rows.reduce((sum, row) => sum + row.coverage.due, 0)}</td>
              <td>{activities.length}</td><td>{new Set(activities.map(item => item.customerId).filter(Boolean)).size}</td>
              <td colSpan={2}>—</td><td>{rows.reduce((sum, row) => sum + row.outsideSchedule, 0)}</td>
              <td>—</td><td>{rows.reduce((sum, row) => sum + row.contacted, 0)}</td><td>—</td>
              <td>{rows.reduce((sum, row) => sum + row.buy, 0)}</td>
              <td>{rows.reduce((sum, row) => sum + row.appointments, 0)}</td><td>—</td>
              <td>{rows.reduce((sum, row) => sum + row.reminders, 0)}</td>
              <td>{rows.reduce((sum, row) => sum + row.timely, 0)}</td>
              <td>{rows.reduce((sum, row) => sum + row.adverse, 0)}</td><td>—</td>
            </tr></tfoot>
          </table>
        </div>
        </details>
      </div>
      <details className="panel report-paired"><summary className="panel-head"><strong>Giữ chân, tái mua &amp; Hiệu quả theo kênh</strong></summary>
        <div className="report-grid"><section className="panel">
          <div className="panel-head">
            <div>
              <h2>Giữ chân và tái mua</h2>
              <p>Các chỉ số trong kỳ dùng cùng bộ lọc ngày và nhân viên. Mỗi khách chỉ tính một lần.</p>
            </div>
          </div>
          <div className="table-wrap"><table>
            <tbody>
              <tr>
                <td>Khách có đơn mua trong kỳ</td>
                <td>
                  <b>{customersWithOrders}</b>
                </td>
              </tr>
              <tr>
                <td>Khách tái mua trong kỳ</td>
                <td>
                  <b>{multiBuyers}</b>
                </td>
              </tr>
              <tr>
                <td>Tỷ lệ khách cũ quay lại trong kỳ</td>
                <td>
                  <b>{currentBuyers.size ? `${(100 * returningBuyers / currentBuyers.size).toFixed(1)}%` : "—"}</b>
                </td>
              </tr>
              <tr>
                <td>Đơn mua trong kỳ <Link href={`/reports?${orderLink}#orders-in-period`}>Xem từng đơn</Link></td>
                <td>
                  <b>{purchasedOrders.length}</b>
                </td>
              </tr>
              <tr><td>Khách từng mua — lũy kế đến cuối kỳ</td><td><b>{cumulativeBuyers}</b></td></tr>
              <tr><td>Khách có ít nhất 2 đơn — lũy kế đến cuối kỳ</td><td><b>{cumulativeRepeat}</b></td></tr>
              <tr>
                <td>Lượt đến hạn hết liệu trình</td>
                <td>
                  <b>{dueForRepurchase}</b>
                </td>
              </tr>
              <tr>
                <td>Doanh thu mua lại</td>
                <td>
                  <b>{money.format(repurchaseRevenue)}</b>
                </td>
              </tr>
            </tbody>
          </table></div>
          <p className="report-formula">Doanh thu mua lại = tổng giá trị đơn Mua lại có trạng thái Mua hàng trong kỳ. Đơn hủy/đơn trả hàng không được cộng. Chỉ số này không chứng minh doanh thu phát sinh nhờ CSKH và chưa khấu trừ hoàn tiền từng phần nếu Haravan chưa cung cấp số liệu đó. Khách tái mua trong kỳ là khách có ít nhất một đơn Mua lại trong kỳ.</p>
        </section><section className="panel">
          <div className="panel-head">
            <div>
              <h2>Hiệu quả theo kênh</h2>
              <p>Liên lạc và chốt theo từng kênh chăm sóc</p>
            </div>
          </div>
          <div className="table-wrap"><table>
            <thead>
              <tr>
                <th>KÊNH</th>
                <th>LƯỢT</th>
                <th>LIÊN LẠC</th>
                <th>CHỐT</th>
              </tr>
            </thead>
            <tbody>
              {channels.map((item) => (
                <tr key={item.channel}>
                  <td>{item.channel}</td>
                  <td>{item.total}</td>
                  <td>{(item.contactRate * 100).toFixed(1)}%</td>
                  <td>{(item.closeRate * 100).toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="report-total"><tr><th scope="row">Tổng cộng</th>
              <td>{channelTotals.visits}</td>
              <td>{channelTotals.visits ? `${(100 * channelTotals.contacted / channelTotals.visits).toFixed(1)}%` : "—"}</td>
              <td>{channelTotals.visits ? `${(100 * channelTotals.closed / channelTotals.visits).toFixed(1)}%` : "—"}</td>
            </tr></tfoot>
          </table></div>
        </section></div>
      </details>
      <div className="report-grid">
      <details className="panel report-paired"><summary className="panel-head"><strong>Báo cáo kỳ so sánh &amp; Kỷ luật chăm sóc</strong></summary>
        <div className="report-grid"><section className="panel">
          <div className="panel-head">
            <div>
              <h2>Báo cáo kỳ và so sánh</h2>
            </div>
          </div>
          <div className="table-wrap"><table>
            <thead>
              <tr>
                <th>CHỈ SỐ</th>
                <th>KỲ NÀY</th>
                <th>KỲ TRƯỚC</th>
                <th>CHÊNH LỆCH</th>
              </tr>
            </thead>
            <tbody>
              {metric("Số đơn", orders.length, previousOrders.length)}
              {metric(
                "Doanh thu mua lại",
                repurchaseRevenue,
                previousRevenue,
                (value) => money.format(value),
              )}
              {metric(
                "Khách mới",
                orders.filter((item) => item.purchaseType === "Mua mới").length,
                previousOrders.filter((item) => item.purchaseType === "Mua mới")
                  .length,
              )}
              {metric(
                "Lượt chăm sóc",
                activities.length,
                previousActivities.length,
              )}
            </tbody>
          </table></div>
        </section><section className="panel">
          <div className="panel-head">
            <div>
              <h2>Kỷ luật chăm sóc</h2>
            </div>
          </div>
          <div className="discipline-list">
            <p>
              <CalendarCheck2 />
              <span>Nhiệm vụ trong kỳ</span>
              <b>{tasks.length}</b>
            </p>
            <p>
              <CheckCircle2 />
              <span>Đã hoàn thành</span>
              <b>
                {tasks.filter((item) => item.status === "done").length} (
                {(taskCompletion * 100).toFixed(1)}%)
              </b>
            </p>
            <p>
              <CheckCircle2 />
              <span>Nhắc tái mua đúng lúc</span>
              <b>
                {timelyReminders}/{totalReminders} (
                {(timelyRate * 100).toFixed(1)}%)
              </b>
            </p>
          </div>
        </section></div>
      </details>
      <details className="panel report-paired"><summary className="panel-head"><strong>Lý do khách chưa mua lại &amp; Từ chối liên hệ</strong></summary>
        <div className="report-grid"><section className="panel">
        <div className="panel-head">
          <div>
            <h2>Lý do khách chưa mua lại</h2>
          </div>
        </div>
        <div className="reason-bars">
          {noPurchaseReasons.map((reason) => {
            const count = activities.filter(
              (item) => item.noPurchaseReason?.split("; ").includes(reason),
            ).length;
            return (
              <div key={reason}>
                <span>{reason}</span>
                <div>
                  <i
                    style={{
                      width: `${activities.length ? (count / activities.length) * 100 : 0}%`,
                    }}
                  />
                </div>
                <b>{count}</b>
              </div>
            );
          })}
        </div>
      </section>      {canSeeAll(user) && <section className="panel"><h3 className="panel-head">Lý do từ chối liên hệ</h3>
        <div className="panel-head"><div><h2>Lý do từ chối liên hệ</h2>
          <p>Mỗi khách tính theo lần cập nhật gần nhất trong kỳ. Bộ lọc nhân viên áp dụng theo người ghi nhận.</p></div></div>
        <div className="table-wrap"><table>
          <thead><tr><th scope="col">Lý do</th><th scope="col">Số khách</th></tr></thead>
          <tbody>
            <tr><td>Ngại nghe gọi · Chỉ nhận tin nhắn Zalo</td><td>{refusalCounts.get("zalo-only") ?? 0}</td></tr>
            <tr><td>Không làm phiền dưới mọi hình thức</td><td>{refusalCounts.get("all") ?? 0}</td></tr>
          </tbody>
          <tfoot className="report-total"><tr><th scope="row">Tổng cộng</th><td>{refusalRows.reduce((sum, row) => sum + row.count, 0)}</td></tr></tfoot>
        </table></div>
      </section>}
</div>
      </details>
      <details className="panel report-paired" open={Boolean(params.occasion)}><summary className="panel-head"><strong>Kết quả chăm sóc dịp lễ &amp; Phản ứng sức khỏe SKU</strong></summary>
        <div className="report-grid">      {canSeeAll(user) && <section className="panel"><h3 className="panel-head">Kết quả chăm sóc dịp lễ</h3>
        <form className="report-filter" method="get">
          <input type="hidden" name="from" value={from} /><input type="hidden" name="to" value={to} />
          {params.owner && <input type="hidden" name="owner" value={params.owner} />}
          <label>Dịp lễ<select name="occasion" defaultValue={params.occasion || ""}>
            <option value="">Tất cả dịp lễ</option>{careOccasions.map(occasion => <option key={occasion}>{occasion}</option>)}
          </select></label>
          <button className="secondary-button">Lọc dịp lễ</button>
        </form>
        <div className="table-wrap"><table><thead><tr><th>Nhân viên</th><th>Dịp lễ</th><th>Hoàn thành</th><th>Bỏ lỡ</th></tr></thead>
          <tbody>{[...occasionStats.values()].map(row => <tr key={JSON.stringify([row.owner, row.occasion])}>
            <td>{row.owner}</td><td>{row.occasion}</td><td>{row.done}</td><td>{row.missed}</td>
          </tr>)}</tbody>
          <tfoot className="report-total"><tr><th scope="row" colSpan={2}>Tổng cộng</th>
            <td>{[...occasionStats.values()].reduce((sum, row) => sum + row.done, 0)}</td>
            <td>{[...occasionStats.values()].reduce((sum, row) => sum + row.missed, 0)}</td></tr></tfoot>
        </table></div>
        {!occasionStats.size && <p>Chưa có lịch hoàn thành hoặc bỏ lỡ trong kỳ.</p>}
      </section>}
      {hasPermission(user, "tickets") && <section className="panel"><h3 className="panel-head">Phản ứng sức khỏe theo SKU và số lô</h3>
        <div className="table-wrap"><table><thead><tr><th>Tháng</th><th>SKU</th><th>Số lô</th><th>Số phiếu</th></tr></thead>
          <tbody>{[...healthGroups.entries()].sort(([, a], [, b]) => b.month.localeCompare(a.month) || a.sku.localeCompare(b.sku))
            .map(([key, row]) => <tr key={key}><td>{row.month}</td><td>{row.sku}</td><td>{row.lot}</td><td>{row.count}</td></tr>)}
            {!healthCases.length && <tr><td colSpan={4}>Chưa có phiếu liên quan sức khỏe trong kỳ.</td></tr>}
          </tbody><tfoot className="report-total"><tr><th scope="row" colSpan={3}>Tổng cộng</th><td>{healthCases.length}</td></tr></tfoot></table></div>
      </section>}
</div>
      </details>
      {canSeeAll(user) && !user?.mustChangePassword && <details className="panel report-paired">
        <summary className="panel-head"><strong>Nhập đơn sàn từ Excel</strong></summary>
        <MarketplaceOrderImport />
      </details>}
      </div>
      <details className="panel list-panel"><summary className="panel-head"><strong>Đơn mua và doanh số theo kênh</strong></summary>
        <div className="panel-head"><h2>Đơn mua và doanh số theo kênh</h2>
          {canSeeAll(user) && !user?.mustChangePassword && <Link href="/reports/channels">
            Danh mục kênh bán{unmappedChannels.size ? ` · ${unmappedChannels.size} mã chưa phân loại` : ""}
          </Link>}</div>
        <div className="table-wrap"><table><thead><tr><th>Kênh</th><th>Số đơn</th><th>Doanh số sau trừ ship</th></tr></thead>
          <tbody>{[...salesByChannel].sort(([a], [b]) => a.localeCompare(b, "vi")).map(([channel, row]) =>
            <tr key={channel}><td><Link href={`/reports?${new URLSearchParams({ ...orderParams, channel })}#orders-in-period`}>{salesChannelLabel(channelMap, channel)}</Link></td>
              <td>{row.count}</td><td>{money.format(row.revenue)}</td></tr>)}
            <tr className="report-total"><th scope="row">Tổng cộng</th><td>{purchasedOrders.length}</td><td>{money.format([...salesByChannel.values()].reduce((sum, row) => sum + row.revenue, 0))}</td></tr>
          </tbody></table></div>
      </details>
      {showOrders && <section id="orders-in-period" className="panel list-panel">
        <div className="panel-head"><div><h2>Đơn mua từ {from} đến {to}</h2>
          <p>Đếm theo ngày tạo đơn (giờ Việt Nam), trạng thái Mua hàng và người phụ trách CRM.</p></div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Mã đơn</th><th>Ngày tính</th><th>Kênh</th><th>Người bán</th><th>Phụ trách CRM</th><th>Tiền hàng sau trừ ship</th><th>Trong số tổng kỳ</th>{canSeeAll(user) && <th>Đối soát</th>}</tr></thead>
          <tbody>
            {detailOrders.slice((orderPage - 1) * orderSize, orderPage * orderSize).map(item => {
              const effective = effectiveReportOrder(item);
              const included = !item.reportAdjustment?.excluded && reportSalesEligible(item) && orderMatches(effective) && effective.status === "Mua hàng" && inRange(effective.orderDate, from, to);
              return <tr key={item.id}><td>{item.code}</td><td>{effective.orderDate || "—"}</td><td>{salesChannelLabel(channelMap, effective.channel)}</td><td>{item.salesperson}</td><td>{effective.owner}</td><td>{money.format(effective.total)}<small> · Ship {item.shippingFee == null ? "chưa rõ" : money.format(item.shippingFee)}</small></td>
                <td>{included ? "Có" : orderReportBlockReason(item) || (effective.status !== "Mua hàng" ? effective.status : "Ngoài bộ lọc")}</td>
                {canSeeAll(user) && <td>{item.haravanId && <OrderReportReconciliation id={item.id} code={item.code} date={item.orderDate} status={item.status} owner={item.owner} channel={item.channel} adjustment={item.reportAdjustment} />}</td>}
              </tr>;
            })}
            {!detailOrders.length && <tr><td colSpan={canSeeAll(user) ? 8 : 7}>Không có đơn trong kỳ đã chọn.</td></tr>}
          </tbody>
        </table></div>
        <Pagination page={orderPage} size={orderSize} total={detailOrders.length} pathname="/reports" params={orderParams} />
      </section>}
    </>
  );
}
