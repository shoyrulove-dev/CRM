import { reportDay } from "./report-filters";
import type { CareActivity, CareTask, SalesOrder } from "./types";
import type { PurchaseBaseline } from "./customer-report-metrics";

const dayMs = 86400000;
const skuKey = (value?: string) => value?.trim().toUpperCase() || "";

export function skuReminderOutcomes(orders: SalesOrder[], tasks: CareTask[], from: string, to: string, asOf: string) {
  const dates = new Map<string, number[]>();
  const sourceDays = new Map<string, number>();
  const key = (id: string, sku: string) => JSON.stringify([id, sku]);
  for (const order of orders) {
    if (!order.customerId || order.status !== "Mua hàng") continue;
    const day = Date.parse(reportDay(order.orderDate));
    if (!Number.isFinite(day) || day > Date.parse(asOf)) continue;
    if (order.id) sourceDays.set(order.id, day);
    for (const sku of new Set(order.products.filter(line => line.quantity > 0).map(line => skuKey(line.sku)))) {
      const pair = key(order.customerId, sku);
      const days = dates.get(pair) ?? [];
      days.push(day);
      dates.set(pair, days);
    }
  }
  const outcome = new Map<string, { reminders: number; repurchases: number; cycles: number; onCycle: number }>();
  const cycleSamples = new Map<string, { sku: string; end: number; repurchased: boolean }>();
  for (const task of tasks) {
    if (task.skuCareStep !== "B3" || !task.customerId || (!task.skuCareClosedByPurchase && !["due", "overdue", "done"].includes(task.status))) continue;
    const day = reportDay(task.dueAt);
    const start = Date.parse(day), end = start + 14 * dayMs;
    for (const { sku, endsOn, orderId } of task.skuCareItems ?? []) {
      const entry = outcome.get(sku) ?? { reminders: 0, repurchases: 0, cycles: 0, onCycle: 0 };
      const purchaseDays = dates.get(key(task.customerId, sku)) ?? [];
      if (day && day >= from && day <= to && end <= Date.parse(asOf)) {
        entry.reminders++;
        if (purchaseDays.some(day => day > start && day <= end)) entry.repurchases++;
      }
      const depletion = Date.parse(endsOn);
      if (endsOn && endsOn >= from && endsOn <= to && depletion + 15 * dayMs <= Date.parse(asOf)) {
        const cycleKey = key(task.customerId, sku);
        const sourceDay = sourceDays.get(orderId);
        if (sourceDay !== undefined && depletion >= (cycleSamples.get(cycleKey)?.end ?? 0)) {
          cycleSamples.set(cycleKey, { sku, end: depletion, repurchased: purchaseDays.some(day =>
            day > sourceDay && day >= depletion - 15 * dayMs && day <= depletion + 15 * dayMs) });
        }
      }
      if (entry.reminders || cycleSamples.has(key(task.customerId, sku))) outcome.set(sku, entry);
    }
  }
  for (const sample of cycleSamples.values()) {
    const entry = outcome.get(sample.sku)!;
    entry.cycles++;
    if (sample.repurchased) entry.onCycle++;
  }
  return outcome;
}
const median = (values: number[]) => {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length ? (values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2 : null;
};

export type SkuCyclePair = { customerId: string; firstCode: string; nextCode: string; firstDay: string; nextDay: string; quantity: number; days: number; daysPerBox: number };

export function skuCycleRows(orders: SalesOrder[], configs: Map<string, number>, include: (order: SalesOrder) => boolean, asOf: string, onPair?: (sku: string, pair: SkuCyclePair) => void) {
  const skus = new Map<string, { name: string; revenue: number; buyers: Set<string>; gaps: number[]; mature: number; repeats: number }>();
  const pairs = new Map<string, { sku: string; dates: { day: string; quantity: number; selected: boolean; code: string; customerId: string }[] }>();
  for (const order of orders) {
    if (!order.customerId || order.status !== "Mua hàng") continue;
    const day = reportDay(order.orderDate);
    if (!day || day > asOf) continue;
    const selected = include(order);
    const quantities = new Map<string, number>();
    for (const line of order.products ?? []) {
      const sku = skuKey(line.sku);
      if (!sku || !(line.quantity > 0)) continue;
      quantities.set(sku, (quantities.get(sku) ?? 0) + line.quantity);
      const row = skus.get(sku) ?? { name: line.name || sku, revenue: 0, buyers: new Set<string>(), gaps: [], mature: 0, repeats: 0 };
      if (selected) {
        row.revenue += line.unitPrice * line.quantity - (line.discount ?? 0);
        row.buyers.add(order.customerId);
      }
      skus.set(sku, row);
    }
    for (const [sku, quantity] of quantities) {
      const key = JSON.stringify([order.customerId, sku]);
      const pair = pairs.get(key) ?? { sku, dates: [] };
      pair.dates.push({ day, quantity, selected, code: order.code, customerId: order.customerId });
      pairs.set(key, pair);
    }
  }
  for (const { sku, dates } of pairs.values()) {
    dates.sort((a, b) => a.day.localeCompare(b.day));
    const row = skus.get(sku)!;
    const first = Date.parse(dates[0].day);
    if (dates[0].selected && first + 90 * dayMs <= Date.parse(asOf)) {
      row.mature++;
      if (dates[1] && Date.parse(dates[1].day) - first <= 90 * dayMs) row.repeats++;
    }
    dates.slice(1).forEach((current, index) => {
      if (!current.selected) return;
      const previous = dates[index];
      const days = (Date.parse(current.day) - Date.parse(previous.day)) / dayMs;
      const daysPerBox = days / previous.quantity;
      row.gaps.push(daysPerBox);
      onPair?.(sku, { customerId: current.customerId, firstCode: previous.code, nextCode: current.code,
        firstDay: previous.day, nextDay: current.day, quantity: previous.quantity, days, daysPerBox });
    });
  }
  const round = (value: number) => Number(value.toFixed(2));
  return [...skus.entries()].filter(([, row]) => row.buyers.size).sort(([a], [b]) => a.localeCompare(b)).map(([sku, row]) => {
    const actual = median(row.gaps), expected = configs.get(sku);
    return [sku, row.name, row.buyers.size, row.revenue, row.mature, row.mature ? round(100 * row.repeats / row.mature) : "",
      expected ?? "", actual === null ? "" : round(actual), actual !== null && expected ? round(actual / expected) : ""];
  });
}

export function ltv12Rows(orders: SalesOrder[], history: Map<string, PurchaseBaseline>, include: (order: SalesOrder) => boolean, asOf: string, onBuyer?: (sku: string, first: SalesOrder, mature: boolean, revenue: number) => void) {
  const buyers = new Map<string, SalesOrder[]>();
  for (const order of orders) {
    const day = reportDay(order.orderDate);
    if (!order.customerId || order.status !== "Mua hàng" || !day || day > asOf) continue;
    const list = buyers.get(order.customerId) ?? [];
    list.push(order);
    buyers.set(order.customerId, list);
  }
  const groups = new Map<string, { name: string; mature: number; pending: number; revenue: number; pendingRevenue: number }>();
  for (const [id, list] of buyers) {
    list.sort((a, b) => a.orderDate.localeCompare(b.orderDate) || a.code.localeCompare(b.code, undefined, { numeric: true }));
    const first = list[0], day = reportDay(first.orderDate);
    if (!include(first) || first.purchaseType === "Mua lại" || (history.get(id)?.day || day) < day) continue;
    const [year, month, date] = day.split("-").map(Number);
    const end = new Date(Date.UTC(year + 1, month - 1, Math.min(date, new Date(Date.UTC(year + 1, month, 0)).getUTCDate()))).toISOString().slice(0, 10);
    const mature = end <= asOf;
    const revenue = list.reduce((sum, order) => sum + (reportDay(order.orderDate) < end ? order.total : 0), 0);
    const skus = new Map((first.products ?? []).filter(line => skuKey(line.sku) && line.quantity > 0)
      .map(line => [skuKey(line.sku), line.name]));
    for (const [sku, name] of skus) {
      const row = groups.get(sku) ?? { name: name || sku, mature: 0, pending: 0, revenue: 0, pendingRevenue: 0 };
      if (mature) { row.mature++; row.revenue += revenue; } else { row.pending++; row.pendingRevenue += revenue; }
      groups.set(sku, row);
      onBuyer?.(sku, first, mature, revenue);
    }
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([sku, row]) =>
    [sku, row.name, row.mature, row.pending, row.pendingRevenue, row.revenue, row.mature ? Math.round(row.revenue / row.mature) : "Chưa đủ dữ liệu"]);
}

export function attributeOrders(orders: SalesOrder[], activities: CareActivity[], windowDays = 7, preferExplicit = true) {
  const byCustomer = new Map<string, CareActivity[]>();
  for (const activity of activities) {
    if (!activity.customerId || activity.contactStatus !== "Liên lạc được" || !reportDay(activity.occurredAt)) continue;
    const list = byCustomer.get(activity.customerId) ?? [];
    list.push(activity);
    byCustomer.set(activity.customerId, list);
  }
  for (const list of byCustomer.values()) list.sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || b.id.localeCompare(a.id));
  return orders.flatMap(order => {
    if (order.status !== "Mua hàng") return [];
    const day = reportDay(order.orderDate);
    const timestamp = order.haravanCreatedAt && reportDay(order.haravanCreatedAt) === day ? Date.parse(order.haravanCreatedAt) : NaN;
    const candidates = byCustomer.get(order.customerId) || [];
    const explicitlyLinked = preferExplicit && candidates.find(item => order.id && item.orderId === order.id && item.result === "Mua lại" &&
      (Number.isFinite(timestamp) ? Date.parse(item.occurredAt) <= timestamp : reportDay(item.occurredAt) <= day));
    const activity = explicitlyLinked || candidates.find(item => {
      const gap = (Date.parse(day) - Date.parse(reportDay(item.occurredAt))) / dayMs;
      return Number.isFinite(timestamp) ? timestamp > Date.parse(item.occurredAt) && timestamp - Date.parse(item.occurredAt) <= windowDays * dayMs : gap > 0 && gap <= windowDays;
    });
    return activity ? [{ order, activity }] : [];
  });
}

export function monthlyRetentionRows(orders: SalesOrder[], history: Map<string, PurchaseBaseline>, include: (order: SalesOrder) => boolean, asOf: string, onBuyer?: (month: string, first: SalesOrder, months: number[]) => void) {
  const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
  const buyers = new Map<string, SalesOrder[]>();
  for (const order of orders) {
    const day = reportDay(order.orderDate);
    if (order.status !== "Mua hàng" || !order.customerId || !day || day > asOf) continue;
    const list = buyers.get(order.customerId) ?? [];
    list.push(order);
    buyers.set(order.customerId, list);
  }
  const cohorts = new Map<string, { total: number; months: number[] }>();
  for (const [id, list] of buyers) {
    list.sort((a, b) => a.orderDate.localeCompare(b.orderDate) || a.code.localeCompare(b.code, undefined, { numeric: true }));
    const first = list[0], day = reportDay(first.orderDate);
    if (!include(first) || first.purchaseType === "Mua lại" || (history.get(id)?.day || day) < day) continue;
    const month = day.slice(0, 7);
    const row = cohorts.get(month) ?? { total: 0, months: Array<number>(12).fill(0) };
    row.total++;
    const months = [...new Set(list.map(order => monthIndex(reportDay(order.orderDate)) - monthIndex(day)))]
      .filter(offset => offset >= 1 && offset <= 12);
    for (const offset of months) row.months[offset - 1]++;
    onBuyer?.(month, first, months.filter(offset => monthIndex(month) + offset < monthIndex(asOf)).sort((a, b) => a - b));
    cohorts.set(month, row);
  }
  return [...cohorts.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([month, row]) =>
    [month, row.total, ...row.months.map((count, index) =>
      monthIndex(month) + index + 1 < monthIndex(asOf) ? Number((100 * count / row.total).toFixed(2)) : "")]);
}
