import "server-only";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";
import { previewSkuCare, skuCareSettingsId, skuCycleCollection, skuUsageCycle, type SkuCycleConfig } from "./sku-usage-cycle";
import { isHealthHeld, openHealthHolds } from "./health-care-hold";
import type { SalesOrder } from "./types";
import type { Filter } from "mongodb";

export const stockReportsCollection = "customer_sku_stock_reports";
export type StockReport = { customerId: string; sku: string; reportedOn: string; remainingDays: number; recordedAt: Date; employee: string };
const purchaseFilter: Filter<SalesOrder> = { status: "Mua hàng", deliveryState: { $nin: ["returned", "not_shipped"] } };

export async function customerSkuPreview(customerId: string) {
  if (!hasDatabase()) return [];
  const db = await getDatabase();
  const [orders, configs, reports, holds, settings] = await Promise.all([
    db.collection<SalesOrder>("orders").find({
      customerId, ...purchaseFilter,
    }, { projection: { orderDate: 1, products: 1, deliveredOn: 1 } }).toArray(),
    db.collection<SkuCycleConfig>(skuCycleCollection).find().toArray(),
    db.collection<StockReport>(stockReportsCollection).find({ customerId }).sort({ recordedAt: 1, _id: 1 }).toArray(),
    openHealthHolds([customerId]),
    db.collection("settings").findOne({ id: skuCareSettingsId }),
  ]);
  const latest = new Map(reports.map(report => [report.sku, report]));
  const configured = new Map(configs.map(config => [config._id, config]));
  return summarizeSkuPurchases(orders, configured).map(([sku, row]) => {
    const hasUsageCycle = row.purchases.some(purchase => purchase.daysPerBox > 0);
    const cycle = hasUsageCycle ? skuUsageCycle(row.purchases, latest.get(sku)) : null;
    const held = isHealthHeld({ customerId, productSku: sku, purpose: "Nhắc tái mua" }, holds);
    return {
      sku, name: row.name, count: row.orders.size, last: row.last, stockReport: latest.get(sku), cycle, held, hasUsageCycle,
      steps: cycle ? previewSkuCare({ lastOrder: row.last, deliveredOn: row.deliveredOn, endsOn: cycle.endsOn,
        longTerm: configured.get(sku)?.category === "Liệu trình dài hạn", followUpDays: configured.get(sku)?.followUpDays }, settings?.steps, settings?.holidays) : [],
    };
  }).sort((a, b) => b.last.localeCompare(a.last) || a.sku.localeCompare(b.sku));
}

export function summarizeSkuPurchases(orders: (SalesOrder & { _id?: unknown })[], configured: Map<string, SkuCycleConfig>) {
  const bySku = new Map<string, { name: string; orders: Set<string>; last: string; lastOrderId: string; deliveredOn?: string; purchases: Parameters<typeof skuUsageCycle>[0] }>();
  for (const order of orders) {
    const day = reportDay(order.orderDate);
    if (!day) continue;
    for (const line of order.products ?? []) {
      const sku = line.sku?.trim().toUpperCase();
      if (!sku || !(line.quantity > 0)) continue;
      const components = configured.get(sku)?.components;
      for (const part of components?.length ? components : [{ sku, quantity: 1 }]) {
        const row = bySku.get(part.sku) ?? { name: part.sku === sku ? line.name : part.sku, orders: new Set<string>(), last: "", lastOrderId: "", purchases: [] };
        row.orders.add(String(order.id ?? order._id));
        if (day >= row.last) {
          row.last = day;
          row.lastOrderId = order.id || String(order._id);
          row.deliveredOn = order.deliveredOn;
        }
        const config = configured.get(part.sku);
        if (config) row.purchases.push({ orderedOn: day, deliveredOn: order.deliveredOn, quantity: line.quantity * part.quantity, daysPerBox: config.daysPerBox });
        bySku.set(part.sku, row);
      }
    }
  }
  return [...bySku];
}

export async function customerDepletionDates(ids?: string[], asOf?: string) {
  const result = new Map<string, { sku: string; endsOn: string }[]>();
  if (!hasDatabase() || ids?.length === 0) return result;
  const db = await getDatabase();
  const scope = ids ? { customerId: { $in: ids } } : {};
  const configs = await db.collection<SkuCycleConfig>(skuCycleCollection).find().toArray();
  const configured = new Map(configs.map(config => [config._id, config]));
  const stock = new Map<string, StockReport>();
  for await (const report of db.collection<StockReport>(stockReportsCollection).find(scope).sort({ recordedAt: 1, _id: 1 })) {
    if (asOf && report.reportedOn > asOf) continue;
    stock.set(JSON.stringify([report.customerId, report.sku]), report);
  }
  if (!configs.length && !stock.size) return result;
  let group: (SalesOrder & { _id: unknown })[] = [];
  const evaluate = () => {
    if (!group.length || !group[0].customerId) return;
    const id = group[0].customerId;
    const dates = summarizeSkuPurchases(group, configured).flatMap(([sku, row]) => {
      if (!row.purchases.some(purchase => purchase.daysPerBox > 0)) return [];
      const cycle = skuUsageCycle(row.purchases, stock.get(JSON.stringify([id, sku])));
      return cycle ? [{ sku, endsOn: cycle.endsOn }] : [];
    });
    if (dates.length) result.set(id, dates);
  };
  for await (const order of db.collection<SalesOrder>("orders").find({ ...purchaseFilter, ...scope, ...(asOf ? { orderDate: { $lte: asOf } } : {}) },
    { projection: { customerId: 1, orderDate: 1, products: 1, deliveredOn: 1 } }).sort({ customerId: 1 })) {
    if (group.length && group[0].customerId !== order.customerId) { evaluate(); group = []; }
    group.push(order);
  }
  evaluate();
  return result;
}

export async function customersBySkuDepletion(window?: string | null, selectedSku?: string | null) {
  if (!window || !["7", "14", "30", "past"].includes(window)) return null;
  const now = new Date(), today = reportDay(now.toISOString());
  const end = window === "past" ? today : reportDay(new Date(now.getTime() + Number(window) * 86400000).toISOString());
  const skuFilter = selectedSku?.trim().toUpperCase();
  return [...await customerDepletionDates()].filter(([, dates]) => dates.some(({ sku, endsOn }) =>
    (!skuFilter || sku === skuFilter) && (window === "past" ? endsOn < today : endsOn >= today && endsOn <= end)))
    .map(([id]) => id);
}

export async function customerActiveSkuSummary(ids: string[]) {
  const today = reportDay(new Date().toISOString());
  return new Map([...await customerDepletionDates(ids)].flatMap(([id, dates]) => {
    const active = dates.filter(row => row.endsOn >= today)
      .sort((a, b) => a.endsOn.localeCompare(b.endsOn) || a.sku.localeCompare(b.sku));
    return active.length ? [[id, { activeSkus: active.map(row => row.sku).join(", "), nextDepletion: active[0].endsOn }] as const] : [];
  }));
}
