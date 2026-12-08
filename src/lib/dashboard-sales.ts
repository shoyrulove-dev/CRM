import "server-only";
import { collections, getReportData } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { effectiveReportOrders } from "./order-report-adjustment";
import { automaticGiftUnits, confirmedGiftUnits } from "./order-gift-split";
import { dayBounds } from "./month-range";
import { reportDay, reportPeriod } from "./report-filters";
import { canSeeAll, type SessionUser } from "./session";
import type { SalesOrder } from "./types";

const dayMs = 86400000;

export async function getDashboardSales(user: SessionUser, from: string, to: string) {
  const period = reportPeriod(from, to)!;
  const all = canSeeAll(user);
  const dateScope = (field: string) => [
    { [field]: { $regex: /^\d{4}-\d{2}-\d{2}$/, $gte: period.previousFrom, $lte: to } },
    { [field]: { $regex: /T/, $gte: dayBounds(period.previousFrom)!.$gte, $lte: dayBounds(to)!.$lte } },
  ];
  const source = hasDatabase()
    ? await (await getDatabase()).collection<SalesOrder>(collections.orders).find({
      $and: [
        { $or: [...dateScope("orderDate"), ...dateScope("reportAdjustment.date")] },
        ...(all ? [] : [{ $or: [{ owner: user.name }, { "reportAdjustment.owner": user.name }] }]),
      ],
    }, { projection: { orderDate: 1, haravanCreatedAt: 1, status: 1, owner: 1, channel: 1, deliveryState: 1, total: 1,
      shippingFee: 1, products: 1, giftSplits: 1, haravanGiftPromotion: 1, reportAdjustment: 1 } }).toArray()
    : (await getReportData(user, { sections: ["orders"], purchaseReport: true })).orders;
  const hourly = from === to;
  const span = (Date.parse(to) - Date.parse(from)) / dayMs + 1;
  const bucketSize = hourly ? 1 : Math.max(1, Math.ceil(span / 30));
  const points = Array.from({ length: hourly ? 24 : Math.ceil(span / bucketSize) }, (_, index) => {
    const date = new Date(Date.parse(from) + index * bucketSize * dayMs);
    return { label: hourly ? `${String(index).padStart(2, "0")}:00` : `${date.getUTCDate()}/${date.getUTCMonth() + 1}`, current: 0, previous: 0 };
  });
  const products = new Map<string, { name: string; sku: string; quantity: number }>();
  let total = 0, previousTotal = 0, orderCount = 0, units = 0, missingHours = 0;
  for (const order of effectiveReportOrders(source)) {
    if (order.status !== "Mua hàng" || (!all && order.owner !== user.name)) continue;
    const day = reportDay(order.orderDate);
    if (day < period.previousFrom || day > to) continue;
    const current = day >= from;
    if (current) {
      total += order.total;
      orderCount++;
      for (const [index, line] of (order.products ?? []).entries()) {
        const quantity = line.unitPrice > 0 ? Math.max(0, line.quantity - (confirmedGiftUnits(order, index) ?? automaticGiftUnits(order, index) ?? 0)) : 0;
        if (!Number.isFinite(quantity) || quantity <= 0) continue;
        units += quantity;
        const sku = line.sku?.trim().toUpperCase() || "";
        const name = line.name?.trim() || sku || "Sản phẩm tùy chọn";
        const key = sku || name.toLocaleLowerCase("vi");
        const product = products.get(key) ?? { name, sku, quantity: 0 };
        product.quantity += quantity;
        products.set(key, product);
      }
    } else previousTotal += order.total;
    const timestamp = [order.haravanCreatedAt, order.orderDate].find(value => value?.includes("T") && reportDay(value) === day);
    if (hourly && !timestamp) {
      missingHours++;
      continue;
    }
    const index = hourly ? new Date(Date.parse(timestamp!) + 7 * 3600000).getUTCHours()
      : Math.floor((Date.parse(day) - Date.parse(current ? from : period.previousFrom)) / dayMs / bucketSize);
    const point = points[index];
    if (point) point[current ? "current" : "previous"] += order.total;
  }
  return { points, total, previousTotal, orderCount, units, missingHours, period,
    top: [...products.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name, "vi")).slice(0, 5) };
}
