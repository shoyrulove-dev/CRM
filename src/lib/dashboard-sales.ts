import "server-only";
import { collections, getReportData } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { effectiveReportOrders } from "./order-report-adjustment";
import { automaticGiftUnits, confirmedGiftUnits, giftReportLineDiscount } from "./order-gift-split";
import { dayBounds } from "./month-range";
import { reportDay } from "./report-filters";
import { loadPurchaseHistory } from "./purchase-history";
import { canSeeAll, type SessionUser } from "./session";
import type { SalesOrder } from "./types";
import { salesChannelKey } from "./sales-channel-map";

const dayMs = 86400000;

export async function getDashboardSales(user: SessionUser, from: string, to: string, employee = "", channel = "") {
  const owner = canSeeAll(user) ? employee : user.name;
  const db = hasDatabase() ? await getDatabase() : null;
  const projection = { id: 1, code: 1, orderDate: 1, haravanCreatedAt: 1, customerId: 1, purchaseType: 1, status: 1, owner: 1, channel: 1,
    deliveryState: 1, total: 1, shippingFee: 1, products: 1, giftSplits: 1, haravanGiftPromotion: 1, reportAdjustment: 1 };
  const dateScope = (field: string) => [
    { [field]: { $regex: /^\d{4}-\d{2}-\d{2}$/, $gte: from, $lte: to } },
    { [field]: { $regex: /T/, $gte: dayBounds(from)!.$gte, $lte: dayBounds(to)!.$lte } },
  ];
  const source = db
    ? await db.collection<SalesOrder>(collections.orders).find({
      $and: [
        { $or: [...dateScope("orderDate"), ...dateScope("reportAdjustment.date")] },
        ...(owner ? [{ $or: [{ owner }, { "reportAdjustment.owner": owner }] }] : []),
      ],
    }, { projection }).toArray()
    : (await getReportData(user, { sections: ["orders"], purchaseReport: true })).orders;
  const selected = effectiveReportOrders(source).filter(order => {
    const day = reportDay(order.orderDate);
    return order.status === "Mua hàng" && (!owner || order.owner === owner) &&
      (!channel || salesChannelKey(order.channel || "") === salesChannelKey(channel)) && day >= from && day <= to;
  });
  const ids = [...new Set(selected.map(order => order.customerId).filter(Boolean))];
  const [history, customerOrders] = await Promise.all([
    loadPurchaseHistory(ids),
    db && ids.length ? db.collection<SalesOrder>(collections.orders).find({ customerId: { $in: ids } }, { projection }).toArray() : source,
  ]);
  const span = (Date.parse(to) - Date.parse(from)) / dayMs + 1;
  const bucketSize = Math.max(1, Math.ceil(span / 31));
  const points = Array.from({ length: Math.ceil(span / bucketSize) }, (_, index) => {
    const date = new Date(Date.parse(from) + index * bucketSize * dayMs);
    return { label: `${date.getUTCDate()}/${date.getUTCMonth() + 1}${span > 366 ? `/${date.getUTCFullYear()}` : ""}`, total: 0, repeat: 0 };
  });
  const products = new Map<string, { name: string; sku: string; revenue: number }>();
  let total = 0, repeatTotal = 0, units = 0;
  for (const order of selected) {
    const day = reportDay(order.orderDate);
    const point = points[Math.floor((Date.parse(day) - Date.parse(from)) / dayMs / bucketSize)];
    if (!point) continue;
    total += order.total;
    point.total += order.total;
    const baseline = history.get(order.customerId);
    if (order.purchaseType === "Mua lại" || (baseline && baseline.day < day)) {
      repeatTotal += order.total;
      point.repeat += order.total;
    }
  }
  const selectedIds = new Set(selected.map(order => order.id));
  const seenByCustomer = new Map<string, Set<string>>();
  const chronology = effectiveReportOrders(customerOrders).filter(order => order.status === "Mua hàng" && reportDay(order.orderDate) <= to)
    .sort((a, b) => reportDay(a.orderDate).localeCompare(reportDay(b.orderDate)) ||
      (a.haravanCreatedAt && b.haravanCreatedAt ? Date.parse(a.haravanCreatedAt) - Date.parse(b.haravanCreatedAt) : 0) ||
      (a.code || "").localeCompare(b.code || "", undefined, { numeric: true }) || a.id.localeCompare(b.id));
  for (const order of chronology) {
    const seen = seenByCustomer.get(order.customerId) ?? new Set<string>();
    const baseline = history.get(order.customerId);
    if (baseline && baseline.day < reportDay(order.orderDate)) for (const sku of baseline.skus) seen.add(sku.trim().toUpperCase());
    const lines = (order.products ?? []).map((line, index) => {
      const automatic = automaticGiftUnits(order, index);
      const gifts = confirmedGiftUnits(order, index) ?? automatic ?? 0;
      const quantity = line.unitPrice > 0 ? Math.max(0, line.quantity - gifts) : 0;
      const net = Math.max(0, Math.min(quantity * line.unitPrice, line.quantity * line.unitPrice - Number(giftReportLineDiscount(order, index, automatic))));
      return { sku: line.sku?.trim().toUpperCase() || "", name: line.name?.trim(), quantity, net: Number.isFinite(net) ? net : 0 };
    });
    if (selectedIds.has(order.id)) {
      const lineTotal = lines.reduce((sum, line) => sum + line.net, 0);
      const factor = lineTotal ? Math.min(1, order.total / lineTotal) : 0;
      for (const line of lines) {
        if (Number.isFinite(line.quantity)) units += line.quantity;
        if (!order.customerId || !line.sku || !seen.has(line.sku) || line.net * factor <= 0) continue;
        const product = products.get(line.sku) ?? { name: line.name || line.sku, sku: line.sku, revenue: 0 };
        product.revenue += line.net * factor;
        products.set(line.sku, product);
      }
    }
    for (const line of lines) if (line.sku && line.quantity > 0) seen.add(line.sku);
    seenByCustomer.set(order.customerId, seen);
  }
  return { points, bucketSize, total, repeatTotal, orderCount: selected.length, units, period: { from, to },
    top: [...products.values()].sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name, "vi")).slice(0, 5) };
}
