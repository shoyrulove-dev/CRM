import "server-only";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";
import { skuCycleCollection, skuUsageCycle, type SkuCycleConfig } from "./sku-usage-cycle";
import type { SalesOrder } from "./types";

export const stockReportsCollection = "customer_sku_stock_reports";
export type StockReport = { customerId: string; sku: string; reportedOn: string; remainingDays: number; recordedAt: Date; employee: string };

export async function customerSkuPreview(customerId: string) {
  if (!hasDatabase()) return [];
  const db = await getDatabase();
  const [orders, configs, reports] = await Promise.all([
    db.collection<SalesOrder>(collections.orders).find({
      customerId, status: "Mua hàng", deliveryState: { $nin: ["returned", "not_shipped"] },
    }, { projection: { orderDate: 1, products: 1 } }).toArray(),
    db.collection<SkuCycleConfig>(skuCycleCollection).find().toArray(),
    db.collection<StockReport>(stockReportsCollection).find({ customerId }).sort({ recordedAt: 1, _id: 1 }).toArray(),
  ]);
  const latest = new Map(reports.map(report => [report.sku, report]));
  const configured = new Map(configs.map(config => [config._id, config]));
  const bySku = new Map<string, { name: string; orders: Set<string>; last: string; purchases: Parameters<typeof skuUsageCycle>[0] }>();
  for (const order of orders) {
    const day = reportDay(order.orderDate);
    if (!day) continue;
    for (const line of order.products ?? []) {
      const sku = line.sku?.trim().toUpperCase();
      if (!sku || !(line.quantity > 0)) continue;
      const components = configured.get(sku)?.components;
      for (const part of components?.length ? components : [{ sku, quantity: 1 }]) {
        const row = bySku.get(part.sku) ?? { name: part.sku === sku ? line.name : part.sku, orders: new Set<string>(), last: day, purchases: [] };
        row.orders.add(String(order._id));
        if (day > row.last) row.last = day;
        const config = configured.get(part.sku);
        if (config) row.purchases.push({ orderedOn: day, quantity: line.quantity * part.quantity, daysPerBox: config.daysPerBox });
        bySku.set(part.sku, row);
      }
    }
  }
  return [...bySku].map(([sku, row]) => ({
    sku, name: row.name, count: row.orders.size, last: row.last, stockReport: latest.get(sku),
    cycle: skuUsageCycle(row.purchases, latest.get(sku)),
  }))
    .sort((a, b) => b.last.localeCompare(a.last) || a.sku.localeCompare(b.sku));
}
