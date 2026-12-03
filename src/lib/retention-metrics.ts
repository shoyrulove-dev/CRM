import { reportDay, reportInRange } from "./report-filters";
type Order = { customerId: string; orderDate: string; status: string; purchaseType: string; total: number };

export function purchaseCohorts90<T extends Order>(orders: T[], history: Map<string, { day: string }>, asOf: string, firstMatches: (order: T) => boolean = () => true) {
  const dates = new Map<string, string[]>();
  const firstRecorded = new Map<string, { day: string; order: T }>();
  for (const order of orders) {
    if (!order.customerId || order.status !== "Mua hàng") continue;
    const day = reportDay(order.orderDate);
    if (!day || day > asOf) continue;
    const list = dates.get(order.customerId) ?? [];
    list.push(day);
    dates.set(order.customerId, list);
    const first = firstRecorded.get(order.customerId);
    if (!first || first.day > day) firstRecorded.set(order.customerId, { day, order });
  }
  const months = new Map<string, { buyers: number; repeated: number; mature: boolean }>();
  for (const [id, days] of dates) {
    days.sort();
    const first = firstRecorded.get(id)!.order;
    if (!firstMatches(first)) continue;
    const historicDay = history.get(id)?.day;
    if (historicDay && historicDay < days[0]) days.unshift(historicDay);
    else if (!historicDay && first.purchaseType === "Mua lại") continue;
    const month = days[0].slice(0, 7);
    const [year, monthNumber] = month.split("-").map(Number);
    const last = Date.UTC(year, monthNumber, 0);
    const row = months.get(month) ?? { buyers: 0, repeated: 0, mature: last + 90 * 86400000 <= Date.parse(asOf) };
    row.buyers++;
    if (days[1] && Date.parse(days[1]) - Date.parse(days[0]) <= 90 * 86400000) row.repeated++;
    months.set(month, row);
  }
  return [...months.entries()].sort(([a], [b]) => b.localeCompare(a));
}
export function retentionMetrics(all: Order[], from: string, to: string) {
  const purchased = all.filter(o => o.status === "Mua hàng");
  const period = purchased.filter(o => reportInRange(o.orderDate, from, to));
  const buyers = new Set(period.map(o => o.customerId));
  const repeatBuyers = new Set(period.filter(o => o.purchaseType === "Mua lại").map(o => o.customerId));
  const cumulative = new Map<string, number>();
  purchased.filter(o => reportInRange(o.orderDate, undefined, to)).forEach(o => cumulative.set(o.customerId, (cumulative.get(o.customerId) || 0) + 1));
  return { customersWithOrders: buyers.size, multiBuyers: repeatBuyers.size,
    repurchaseRate: buyers.size ? repeatBuyers.size / buyers.size : 0,
    repurchaseRevenue: period.filter(o => o.purchaseType === "Mua lại").reduce((sum, o) => sum + o.total, 0),
    cumulativeBuyers: cumulative.size, cumulativeRepeat: [...cumulative.values()].filter(n => n >= 2).length };
}
