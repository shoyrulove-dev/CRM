import "server-only";
import { creditedOrderRevenue, effectiveReportOrders, orderRevenueShares } from "./order-report-adjustment";
import { loadPurchaseHistory } from "./purchase-history";
import { dayBounds } from "./month-range";
import type { CareActivity, SalesOrder } from "./types";
import { collections, getReportData } from "./data-store";
import { canSeeAll, hasPermission, type SessionUser } from "./session";
import { reportDay, reportInRange } from "./report-filters";
import { attributeOrders, ltv12Rows, monthlyRetentionRows, skuCycleRows, skuReminderOutcomes, type SkuCyclePair } from "./advanced-customer-reports";
import { getDatabase, hasDatabase } from "./mongodb";
import { skuCycleCollection, type SkuCycleConfig } from "./sku-usage-cycle";
import { loadSalesChannels, salesChannelLabel } from "./sales-channel-map";
import { customerDepletionDates } from "./customer-sku-preview";
import {
  classifyPurchases, countDailyCare, countProductPurchases, ltvRevenueInBand, periodKey, purchaseLabels, summarizePurchases,
  type CustomerReportView,
} from "./customer-report-metrics";

export const reviewPeriods = { day: "Ngày", month: "Tháng", quarter: "Quý", year: "Năm" } as const;
export const attributionSettingsId = "care_attribution_window";
export const rfmSettingsId = "customer_rfm_thresholds";
export const rfmFields = [
  { key: "vipPercent", label: "Top VIP (%)", min: 1, max: 100, initial: 10 },
  { key: "newDays", label: "Khách mới trong (ngày)", min: 1, max: 365, initial: 60 },
  { key: "loyalOrders", label: "Số đơn tối thiểu để tính Trung thành", min: 2, max: 100, initial: 3 },
  { key: "riskDays", label: "Nguy cơ rời bỏ sau (ngày)", min: 1, max: 730, initial: 30 },
  { key: "lostDays", label: "Đã rời bỏ khi vượt (ngày)", min: 2, max: 730, initial: 90 },
] as const;

export function validatedRfmThresholds(input: Record<string, unknown>) {
  const valid = rfmFields.every(({ key, min, max }) => typeof input[key] === "number" &&
    Number.isInteger(input[key]) && Number(input[key]) >= min && Number(input[key]) <= max);
  if (!valid || Number(input.lostDays) <= Number(input.riskDays)) return null;
  return Object.fromEntries(rfmFields.map(({ key }) => [key, Number(input[key])])) as Record<typeof rfmFields[number]["key"], number>;
}
export type CustomerReportFilters = {
  from: string; to: string; owner: string; customer: string; product: string; unit: string; channel?: string; source?: string;
  includeUnattributed?: boolean;
  careChannel?: string;
  detailEmployee?: string;
  detailGroup?: string;
  purchasePeriod?: string;
  purchaseCount?: string;
  revenueBand?: string;
  careGap?: string;
};

export async function getDailyCareDetails(day: string, employee: string, user: SessionUser) {
  const bounds = dayBounds(day);
  if (!bounds || user.mustChangePassword || !hasPermission(user, "reports")) return [];
  const owner = canSeeAll(user) ? employee : user.name;
  if (!hasDatabase()) {
    const { activities } = await getReportData(user, { sections: ["activities"] });
    return activities.filter(item => reportDay(item.occurredAt) === day && (!owner || item.employee === owner))
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
  }
  return (await getDatabase()).collection<CareActivity>(collections.careActivities).find({
    ...(owner ? { employee: owner } : {}),
    $or: [{ occurredAt: day }, { occurredAt: { ...bounds, $regex: /T/ } }],
  }, { projection: { _id: 0, id: 1, customerId: 1, occurredAt: 1, employee: 1, channel: 1, purpose: 1, contactStatus: 1, result: 1, note: 1 } })
    .sort({ occurredAt: -1, id: 1 }).toArray();
}

function depletionMatch(order: SalesOrder, dates: { sku: string; endsOn: string }[] = []) {
  const purchased = new Set((order.products ?? []).filter(line => line.quantity > 0).map(line => line.sku?.trim().toUpperCase()));
  const day = Date.parse(reportDay(order.orderDate));
  const gaps = dates.filter(item => purchased.has(item.sku.trim().toUpperCase()))
    .map(item => Math.abs(day - Date.parse(item.endsOn)) / 86400000).filter(Number.isFinite);
  return !gaps.length ? "Chưa đủ dữ liệu" : gaps.some(gap => gap <= 3) ? "Có" : "Không";
}

export async function getCustomerReport(view: CustomerReportView, filters: CustomerReportFilters, user: SessionUser | null) {
  const { from, to, customer, product, unit, channel } = filters;
  const owner = !user || canSeeAll(user) ? filters.owner : user.name;
  const inRange = (value: string) => reportInRange(value, from, to);
  if (view === "care-days") {
    const { activities } = await getReportData(user, { summary: true, sections: ["activities"] });
    const selected = activities.filter(item => inRange(item.occurredAt) && (!owner || item.employee === owner));
    return {
      headers: ["Ngày chăm sóc", "Khách đã chăm", "Lượt chăm sóc", "Khách liên lạc được"],
      rows: countDailyCare(selected),
      employees: [...new Set(activities.map(item => item.employee).filter(Boolean))].sort(),
      channels: [],
    };
  }

  const showHealthCount = view === "sku-cycle" && hasPermission(user, "tickets");
  const isAttribution = view === "sales-attribution" || view === "sales-care-summary";
  const settings = isAttribution && hasDatabase()
    ? await (await getDatabase()).collection(collections.settings).findOne({ id: attributionSettingsId }) : null;
  const attributionDays = Number.isInteger(settings?.days) && settings!.days >= 1 && settings!.days <= 90 ? Number(settings!.days) : 7;
  const { orders: sourceOrders, customers, activities, tickets, tasks } = await getReportData(user, {
    sections: ["orders", "customers", ...(view === "sales-attribution" || view === "sales-care-summary" ? ["activities" as const] : []),
      ...(showHealthCount ? ["tickets" as const] : []), ...(view === "sku-cycle" ? ["tasks" as const] : [])], purchaseReport: true,
  });
  const orders = effectiveReportOrders(sourceOrders);
  const channels = [...new Set([...orders.map(order => order.channel), channel || ""].filter(Boolean))].sort();
  const channelMatches = (order: { channel: string }) => !channel || order.channel === channel;
  const names = new Map(customers.map(item => [item.id, item.name]));
  if (view === "sales-rfm") {
    const saved = hasDatabase() ? await (await getDatabase()).collection(collections.settings).findOne({ id: rfmSettingsId }) : null;
    const thresholds = validatedRfmThresholds(saved?.thresholds ?? {}) ??
      validatedRfmThresholds(Object.fromEntries(rfmFields.map(field => [field.key, field.initial])))!;
    const asOf = [reportDay(new Date().toISOString()), to].sort()[0];
    const totals = new Map<string, { last: string; count: number; revenue: number }>();
    const selected = new Set<string>();
    for (const order of orders) {
      const day = reportDay(order.orderDate);
      if (!order.customerId || order.status !== "Mua hàng" || !day || day > asOf) continue;
      const row = totals.get(order.customerId) ?? { last: day, count: 0, revenue: 0 };
      if (day > row.last) row.last = day;
      row.count++;
      row.revenue += order.total;
      totals.set(order.customerId, row);
      if (inRange(day) && channelMatches(order) && (!owner || order.owner === owner)) selected.add(order.customerId);
    }
    const ranked = [...totals.entries()].sort(([a, left], [b, right]) => right.revenue - left.revenue || a.localeCompare(b));
    const vipThreshold = ranked[Math.ceil(ranked.length * thresholds.vipPercent / 100) - 1]?.[1].revenue ?? Infinity;
    const depletion = await customerDepletionDates([...selected], asOf);
    return {
      headers: ["Mã khách", "Khách hàng", "Mua gần nhất", "Số ngày từ lần mua cuối", "Số đơn lũy kế", "Doanh thu lũy kế", "Ngày hết muộn nhất", "Nhóm đề xuất"],
      rows: ranked.filter(([id]) => selected.has(id) && (!customer ||
        `${id} ${names.get(id) || ""}`.toLocaleLowerCase("vi").includes(customer.toLocaleLowerCase("vi"))))
        .map(([id, row]) => {
          const days = (Date.parse(asOf) - Date.parse(row.last)) / 86400000;
          const lastDepletion = (depletion.get(id) ?? []).map(item => item.endsOn).sort().at(-1);
          const daysSinceDepletion = lastDepletion ? (Date.parse(asOf) - Date.parse(lastDepletion)) / 86400000 : null;
          const group = row.revenue > 0 && row.revenue >= vipThreshold ? "VIP"
            : row.count === 1 && days <= thresholds.newDays ? "Khách mới"
            : daysSinceDepletion === null ? "Chờ đánh giá theo chu kỳ SKU"
            : daysSinceDepletion > thresholds.lostDays ? "Đã rời bỏ"
            : daysSinceDepletion >= thresholds.riskDays ? "Nguy cơ rời bỏ"
            : row.count >= thresholds.loyalOrders && daysSinceDepletion <= 0 ? "Trung thành" : "Đang theo dõi";
          return [id, names.get(id) || "", row.last, days, row.count, row.revenue, lastDepletion ?? "", group];
        }),
      employees: [...new Set(orders.map(order => order.owner).filter(Boolean))].sort(), channels, thresholds,
    };
  }
  const sources = new Map<string, string>();
  if (view === "sales-retention" || view === "sales-ltv12") {
    for (const customer of customers) if (customer.acquisitionSource) sources.set(customer.id, customer.acquisitionSource);
    const labels = await loadSalesChannels();
    const firstOrders = sourceOrders.filter(order => order.haravanId && order.customerId && reportDay(order.orderDate) &&
      order.status === "Mua hàng" && order.deliveryState !== "returned")
      .sort((a, b) => a.orderDate.localeCompare(b.orderDate) || a.code.localeCompare(b.code, undefined, { numeric: true }));
    for (const order of firstOrders) if (!sources.has(order.customerId)) sources.set(order.customerId, salesChannelLabel(labels, order.channel));
  }
  const sourceOptions = [...new Set([...sources.values(), "Chưa có dữ liệu", filters.source || ""].filter(Boolean))].sort((a, b) => a.localeCompare(b, "vi"));
  const sourceMatches = (id: string) => !filters.source || (sources.get(id) ?? "Chưa có dữ liệu") === filters.source;
  const groupDetails: { customerId: string; name: string; firstCode: string; firstDay: string; value: string | number; mature?: boolean }[] = [];
  function addGroupDetail(group: string, first: typeof orders[number], value: string | number, mature?: boolean) {
    if (filters.detailGroup !== group) return;
    groupDetails.push({ customerId: first.customerId, name: names.get(first.customerId) || first.customerId,
      firstCode: first.code, firstDay: reportDay(first.orderDate), value, mature });
  }
  if (view === "sales-retention") {
    const asOf = reportDay(new Date().toISOString());
    const history = await loadPurchaseHistory(orders.map(order => order.customerId));
    const needle = product.toLocaleLowerCase("vi");
    return {
      headers: ["Tháng mua đầu", "Số khách", ...Array.from({ length: 12 }, (_, i) => `Tháng +${i + 1} (%)`)],
      rows: monthlyRetentionRows(orders, history, order => inRange(order.orderDate) && channelMatches(order) && sourceMatches(order.customerId) &&
        (!owner || order.owner === owner) && (!needle || order.products?.some(line => `${line.sku} ${line.name}`.toLocaleLowerCase("vi").includes(needle))) &&
        (!customer || `${order.customerId} ${names.get(order.customerId) || ""}`.toLocaleLowerCase("vi").includes(customer.toLocaleLowerCase("vi"))), asOf,
        (month, first, months) => addGroupDetail(month, first, months.length ? months.map(offset => `+${offset}`).join(", ") : "—")),
      groupDetails,
      employees: [...new Set(orders.map(order => order.owner).filter(Boolean))].sort(), channels, sourceOptions,
    };
  }
  if (view === "sales-care-summary") {
    const groups = new Map<string, { employee: string; channel: string; visits: number; orders: number; revenue: number; repeatSales: number }>();
    const group = (employee: string, channel: string) => {
      const key = JSON.stringify([employee, channel]);
      const row = groups.get(key) ?? { employee, channel, visits: 0, orders: 0, revenue: 0, repeatSales: 0 };
      groups.set(key, row);
      return row;
    };
    const careChannelLabel = (channel: string) => {
      const key = channel.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (["facebook", "harasocial", "haravansocial"].includes(key)) return "Facebook";
      if (key.startsWith("zalo")) return "Zalo";
      if (["goidien", "telesale", "telesales"].includes(key)) return "Gọi điện";
      return channel || "Chưa rõ kênh chăm sóc";
    };
    const fallbackChannel = (channel: string) => {
      const key = channel.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (["harasocial", "haravansocial", "facebook"].includes(key)) return "Facebook";
      if (["zalo", "web", "website", "landingpage", "pos", "cuahangpos"].includes(key)) return "Zalo";
      return "Chưa rõ kênh chăm sóc";
    };
    for (const activity of activities) {
      if (inRange(activity.occurredAt) && (!owner || activity.employee === owner)) group(activity.employee, careChannelLabel(activity.channel)).visits++;
    }
    const periodOrders = orders.filter(order => inRange(order.orderDate) && channelMatches(order));
    const attributed = attributeOrders(periodOrders, activities, attributionDays, false);
    const nearest = new Map(attributed.map(({ order, activity }) => [order.id, activity]));
    for (const { order, activity } of attributed) {
      if (owner && activity.employee !== owner) continue;
      const row = group(activity.employee, careChannelLabel(activity.channel));
      row.orders++;
      row.revenue += order.total;
    }
    const history = await loadPurchaseHistory(periodOrders.map(order => order.customerId).filter(Boolean));
    const repeatSales = classifyPurchases(orders, history).filter(({ order, repeat }) =>
      (repeat || order.purchaseType === "Mua lại") && inRange(order.orderDate) && channelMatches(order))
      .flatMap(({ order }) => {
        const activity = nearest.get(order.id);
        const channel = activity ? careChannelLabel(activity.channel) : fallbackChannel(order.channel || "");
        return orderRevenueShares(order).filter(share => share.percent > 0).map(share => ({
          order, channel, employee: share.employee || "Chưa phân công", amount: order.total * share.percent / 100,
          label: activity ? `${order.code} · ${activity.purpose}` : `${order.code} · Quy đổi từ kênh bán ${order.channel || "chưa rõ"}`,
        }));
      });
    for (const sale of repeatSales) {
      if (!owner || sale.employee === owner) group(sale.employee, sale.channel).repeatSales += sale.amount;
    }
    return {
      headers: ["Nhân viên chăm sóc", "Kênh chăm sóc", "Lượt chăm trong kỳ", "Doanh số mua lại trong kỳ", "Đơn được gắn", "Doanh thu được gắn", "Doanh thu / lượt chăm trong kỳ"],
      rows: [...groups.values()].sort((a, b) => b.revenue - a.revenue || a.employee.localeCompare(b.employee, "vi"))
        .map(row => [row.employee, row.channel, row.visits, row.repeatSales, row.orders, row.revenue, row.visits ? Math.round(row.revenue / row.visits) : ""]),
      careDetails: filters.detailEmployee !== undefined && (!owner || owner === filters.detailEmployee)
        ? [
          ...activities.filter(item => item.employee === filters.detailEmployee && careChannelLabel(item.channel) === filters.careChannel && inRange(item.occurredAt))
            .map(item => ({ id: item.id, date: item.occurredAt, customerId: item.customerId, name: names.get(item.customerId), label: item.purpose, revenue: null, repeatSale: false })),
          ...attributed.filter(({ activity }) => activity.employee === filters.detailEmployee && careChannelLabel(activity.channel) === filters.careChannel)
            .map(({ order, activity }) => ({ id: order.id, date: order.orderDate, customerId: order.customerId, name: names.get(order.customerId), label: `${order.code} · ${activity.purpose}`, revenue: order.total, repeatSale: false })),
          ...repeatSales.filter(sale => sale.employee === filters.detailEmployee && sale.channel === filters.careChannel)
            .map(sale => ({ id: sale.order.id, date: sale.order.orderDate, customerId: sale.order.customerId, name: names.get(sale.order.customerId), label: sale.label, revenue: sale.amount, repeatSale: true })),
        ].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
        : [],
      employees: [...new Set([...activities.map(row => row.employee), ...repeatSales.map(sale => sale.employee)].filter(Boolean))].sort(), channels, attributionDays,
    };
  }
  if (view === "sku-cycle" || view === "sales-ltv12" || view === "sales-attribution") {
    const asOf = [reportDay(new Date().toISOString()), to].sort()[0];
    const matches = (order: typeof orders[number]) => inRange(order.orderDate) && channelMatches(order) && (!owner || order.owner === owner);
    const employees = [...new Set((view === "sales-attribution" ? activities.map(row => row.employee) : orders.map(row => row.owner)).filter(Boolean))].sort();
    const includesText = (values: unknown[], query: string) => !query || values.join(" ").toLocaleLowerCase("vi").includes(query.toLocaleLowerCase("vi"));
    if (view === "sales-attribution" && filters.includeUnattributed) {
      const eligible = orders.filter(order => order.status === "Mua hàng" && matches(order) &&
        includesText([order.customerId, names.get(order.customerId)], customer) &&
        includesText((order.products ?? []).flatMap(line => [line.sku, line.name]), product));
      const linked = new Map(attributeOrders(eligible, activities, attributionDays)
        .filter(({ activity }) => !user || canSeeAll(user) || activity.employee === user.name)
        .filter(({ activity }) => !filters.careChannel || activity.channel === filters.careChannel)
        .map(({ order, activity }) => [order.id, activity]));
      const staff = new Map<string, { employee: string; orders: number; linked: number; credited: number; creditedDays: number }>();
      const daysToPurchase = (order: typeof eligible[number], activity: typeof activities[number]) =>
        (Date.parse(reportDay(order.orderDate)) - Date.parse(reportDay(activity.occurredAt))) / 86400000;
      function employeeRow(name: string) {
        const employee = name?.trim() || "Chưa phân công";
        const row = staff.get(employee) ?? { employee, orders: 0, linked: 0, credited: 0, creditedDays: 0 };
        staff.set(employee, row);
        return row;
      }
      for (const order of eligible) {
        const ownerRow = employeeRow(order.owner);
        ownerRow.orders++;
        const activity = linked.get(order.id);
        if (activity) {
          ownerRow.linked++;
          const credited = employeeRow(activity.employee);
          credited.credited++;
          credited.creditedDays += daysToPurchase(order, activity);
        }
      }
      const linkedOrders = [...staff.values()].reduce((total, row) => total + row.linked, 0);
      return {
        headers: ["Ngày đơn", "Mã đơn", "Khách hàng", "Phụ trách CRM", "Nhân viên chăm sóc", "Lượt chăm", "Số ngày đến lúc mua", "Tình trạng đối chiếu"],
        rows: [...eligible].sort((a, b) => (b.haravanCreatedAt || b.orderDate).localeCompare(a.haravanCreatedAt || a.orderDate)).map(order => {
          const activity = linked.get(order.id);
          const day = reportDay(order.orderDate);
          return [day, order.code, names.get(order.customerId) || order.customerId, order.owner || "Chưa phân công",
            activity?.employee || "—", activity?.occurredAt || "—",
            activity ? daysToPurchase(order, activity) : "—",
            activity ? "Đã gắn lượt chăm" : "Chưa gắn lượt chăm"];
        }),
        employees, channels, attributionDays,
        attributionSummary: { totalOrders: eligible.length, linkedOrders, unlinkedOrders: eligible.length - linkedOrders,
          creditedEmployees: [...staff.values()].filter(row => row.credited && row.employee !== "Chưa phân công").length,
          staff: [...staff.values()].sort((a, b) => b.orders - a.orders || a.employee.localeCompare(b.employee, "vi")) },
      };
    }
    if (view === "sales-attribution") {
      const attributed = attributeOrders(orders.filter(order => inRange(order.orderDate) && channelMatches(order)), activities, attributionDays)
        .filter(({ order, activity }) => (!owner || activity.employee === owner) &&
          includesText([order.customerId, names.get(order.customerId)], customer) &&
          includesText((order.products ?? []).flatMap(line => [line.sku, line.name]), product))
        .filter(({ order, activity }) => {
          if (!filters.careGap) return true;
          const days = (Date.parse(reportDay(order.orderDate)) - Date.parse(reportDay(activity.occurredAt))) / 86400000;
          return filters.careGap === "0" ? days === 0 : filters.careGap === "1-6" ? days >= 1 && days <= 6
            : filters.careGap === "7-14" ? days >= 7 && days <= 14 : days >= 15;
        })
        .sort((a, b) => b.order.orderDate.localeCompare(a.order.orderDate));
      const customersByDay = new Map<string, Set<string>>();
      for (const { order } of attributed) {
        const day = reportDay(order.orderDate);
        if (!day || !order.customerId) continue;
        const ids = customersByDay.get(day) ?? new Set<string>();
        ids.add(order.customerId);
        customersByDay.set(day, ids);
      }
      const depletionByDay = new Map<string, Awaited<ReturnType<typeof customerDepletionDates>>>();
      for (const [day, ids] of customersByDay) {
        const previousDay = new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);
        depletionByDay.set(day, await customerDepletionDates([...ids], previousDay));
      }
      return {
        headers: ["Ngày đơn", "Mã đơn", "Khách hàng", "Lượt chăm", "Nhân viên chăm sóc", "Kênh chăm sóc", "Mục đích chăm sóc", "Số ngày từ lượt chăm đến đơn", "Đúng ngày hết liệu trình", "Doanh thu được gắn"],
        rows: attributed.map(({ order, activity }) => [reportDay(order.orderDate), order.code, names.get(order.customerId) || order.customerId,
          activity.occurredAt, activity.employee, activity.channel, activity.purpose,
          (Date.parse(reportDay(order.orderDate)) - Date.parse(reportDay(activity.occurredAt))) / 86400000,
          depletionMatch(order, depletionByDay.get(reportDay(order.orderDate))?.get(order.customerId)), order.total]),
        employees, channels, attributionDays,
      };
    }
    const cyclePairs: SkuCyclePair[] = [];
    const rows = view === "sku-cycle" ? await (async () => {
      const configs = hasDatabase() ? await (await getDatabase()).collection<SkuCycleConfig>(skuCycleCollection).find().toArray() : [];
      return skuCycleRows(orders, new Map(configs.map(row => [row._id, row.daysPerBox])),
        order => matches(order) && includesText([order.customerId, names.get(order.customerId)], customer), asOf,
        filters.detailGroup ? (sku, pair) => { if (sku === filters.detailGroup) cyclePairs.push(pair); } : undefined);
    })() : ltv12Rows(orders, await loadPurchaseHistory(orders.map(order => order.customerId)),
      order => matches(order) && sourceMatches(order.customerId) && includesText([order.customerId, names.get(order.customerId)], customer), asOf,
      (sku, first, mature, revenue) => addGroupDetail(sku, first, revenue, mature));
    const healthCounts = new Map<string, number>();
    const reminderOutcomes = view === "sku-cycle" ? skuReminderOutcomes(orders,
      tasks.filter(task => (!owner || task.owner === owner) && includesText([task.customerId, names.get(task.customerId ?? "")], customer)),
      from, to, reportDay(new Date().toISOString())) : null;
    if (showHealthCount) for (const ticket of tickets) {
      const sku = ticket.health?.sku?.trim().toUpperCase();
      if (!sku || !inRange(ticket.createdAt) || (owner && ticket.owner !== owner) ||
          !includesText([ticket.customerId, names.get(ticket.customerId)], customer)) continue;
      healthCounts.set(sku, (healthCounts.get(sku) ?? 0) + 1);
    }
    return {
      headers: view === "sku-cycle" ? ["SKU", "Sản phẩm", "Khách mua", "Doanh thu theo dòng", "Khách đủ 90 ngày", "Tái mua cùng SKU (%)",
        "Chu kỳ lý thuyết (ngày/hộp)", "Chu kỳ thực tế (ngày/hộp)", "Thực tế / lý thuyết", "Lịch B3 đủ 14 ngày", "Mua lại sau B3 (%)",
        "Khách đủ dữ liệu chu kỳ B3", "Mua lại đúng chu kỳ ±15 ngày (%)", ...(showHealthCount ? ["Phiếu sức khỏe trong kỳ"] : [])]
        : ["SKU đơn đầu", "Sản phẩm", "Khách đủ 12 tháng", "Khách chưa đủ 12 tháng", "Doanh thu khách chưa đủ 12 tháng", "Doanh thu khách đủ 12 tháng", "LTV trung bình"],
      rows: rows.filter(row => includesText(row.slice(0, 2), product) &&
          (view !== "sales-ltv12" || ltvRevenueInBand(Number(row[4]) + Number(row[5]), filters.revenueBand)))
        .map(row => {
          if (!reminderOutcomes) return row;
          const outcome = reminderOutcomes.get(String(row[0]));
          return [...row, outcome?.reminders ?? 0, outcome?.reminders ? Number((100 * outcome.repurchases / outcome.reminders).toFixed(2)) : "",
            outcome?.cycles ?? 0, outcome?.cycles ? Number((100 * outcome.onCycle / outcome.cycles).toFixed(2)) : "",
            ...(showHealthCount ? [healthCounts.get(String(row[0])) ?? 0] : [])];
        }), employees, channels, sourceOptions, groupDetails, cyclePairs,
    };
  }
  if (view === "sales-review" || view === "sales-orders") {
    const classified = classifyPurchases(orders, await loadPurchaseHistory(orders.map(order => order.customerId).filter(Boolean)))
      .filter(({ order }) => channelMatches(order));
    const employees = [...new Set(orders.flatMap(item => [item.owner?.trim() || "Chưa phân công", ...orderRevenueShares(item).map(share => share.employee)]).filter(Boolean))].sort();
    if (view === "sales-review") return {
      headers: ["Kỳ", "Phụ trách CRM", "Đơn mua", "Doanh số", "Khách mua", "Khách mua lần đầu", "Tỷ lệ khách mua lần đầu (%)", "Khách mua lại", "Đơn chỉ mua SP cũ", "Đơn chỉ mua SP mới", "Đơn mua cả cũ lẫn mới", "Đơn chưa đủ dữ liệu", "Doanh thu mua lại"],
      rows: summarizePurchases(classified, from, to, owner, unit), employees, channels,
    };
    const selectedOrders = classified.filter(({ order }) => inRange(order.orderDate) &&
      (!filters.purchasePeriod || periodKey(reportDay(order.orderDate), unit) === filters.purchasePeriod));
    return {
      headers: ["Ngày", "Mã đơn", "Kênh", "Mã khách", "Khách hàng", "Phụ trách CRM", "Người bán Haravan",
        owner ? "Doanh số ghi nhận" : "Doanh số", "Phân loại trên đơn", "Phân loại đối chiếu", "Mã đơn đầu đối chiếu", "Kết quả đối chiếu",
        ...(owner ? ["Vai trò trên đơn", "Số đơn tính cho nhân viên", "Giá trị đơn"] : [])],
      rows: selectedOrders.flatMap(({ order, kind, firstCode, repeat, historical }) => {
        const primary = order.owner?.trim() || "Chưa phân công";
        const normalized = { ...order, owner: primary };
        const isPrimary = primary === owner;
        if (owner && !isPrimary && !orderRevenueShares(normalized).some(share => share.employee === owner)) return [];
        return [[reportDay(order.orderDate), order.code, order.channel || "Chưa rõ", order.customerId, names.get(order.customerId) || "",
          primary, order.salesperson || "", creditedOrderRevenue(normalized, owner),
          order.purchaseType === "Mua mới" ? "Tạm xếp mua mới" : order.purchaseType, purchaseLabels[kind], firstCode,
          !order.customerId ? "Thiếu mã khách" : historical ? "Có lịch sử mua đã duyệt" : repeat && order.purchaseType !== "Mua lại" ? "Có đơn trước trong CRM"
            : kind === "unknown" ? "Thiếu dữ liệu đơn đầu hoặc SKU" : kind === "new" ? "Cần lịch sử mua cũ để xác nhận" : "Khớp nhóm mua lại",
          ...(owner ? [isPrimary ? "Phụ trách chính" : "Được chia doanh số", Number(isPrimary), order.total] : [])]];
      }),
      employees, channels,
    };
  }

  const needle = product.toLocaleLowerCase("vi");
  const customerNeedle = customer.toLocaleLowerCase("vi");
  const employees = [...new Set(orders.map(item => item.owner).filter(Boolean))].sort();
  const pairs = countProductPurchases(orders.filter(item => inRange(item.orderDate) && (!owner || item.owner === owner) && channelMatches(item)))
    .filter(row => (!filters.purchaseCount || (filters.purchaseCount === "4+" ? row.times > 3 : row.times === Number(filters.purchaseCount))) && (!needle || `${row.sku} ${row.product || ""}`.toLocaleLowerCase("vi").includes(needle)) &&
      (!customerNeedle || `${row.customerId} ${names.get(row.customerId) || ""}`.toLocaleLowerCase("vi").includes(customerNeedle)));
  if (view === "product-history") return {
    headers: ["Mã khách", "Khách hàng", "SKU", "Sản phẩm", "Số lần mua"],
    rows: pairs.sort((a, b) => (names.get(a.customerId) || a.customerId).localeCompare(names.get(b.customerId) || b.customerId, "vi") || a.sku.localeCompare(b.sku))
      .map(row => [row.customerId, names.get(row.customerId) || "", row.sku, row.product || row.sku, row.times]),
    employees, channels,
  };
  const distribution = new Map<string, { sku: string; product: string; times: number; customers: number }>();
  for (const row of pairs) {
    const key = JSON.stringify([row.sku, row.times]);
    const bucket = distribution.get(key) ?? { sku: row.sku, product: row.product, times: row.times, customers: 0 };
    bucket.customers++;
    distribution.set(key, bucket);
  }
  return {
    headers: ["SKU", "Sản phẩm", "Số lần mua", "Số khách"],
    rows: [...distribution.values()].sort((a, b) => (a.product || a.sku).localeCompare(b.product || b.sku, "vi") || a.sku.localeCompare(b.sku) || a.times - b.times)
      .map(row => [row.sku, row.product || row.sku, row.times, row.customers]),
    employees, channels,
  };
}
