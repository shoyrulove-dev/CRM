import "server-only";
import { collections, getReportData } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { effectiveReportOrders } from "./order-report-adjustment";
import { automaticGiftUnits, confirmedGiftUnits } from "./order-gift-split";
import { dayBounds } from "./month-range";
import { reportDay } from "./report-filters";
import { loadPurchaseHistory } from "./purchase-history";
import { canSeeAll, type SessionUser } from "./session";
import type { SalesOrder } from "./types";

const dayMs = 86400000;

export async function getDashboardSales(user: SessionUser, from: string, to: string) {
  const all = canSeeAll(user);
  const dateScope = (field: string) => [
    { [field]: { $regex: /^\d{4}-\d{2}-\d{2}$/, $gte: from, $lte: to } },
    { [field]: { $regex: /T/, $gte: dayBounds(from)!.$gte, $lte: dayBounds(to)!.$lte } },
  ];
  const source = hasDatabase()
    ? await (await getDatabase()).collection<SalesOrder>(collections.orders).find({
      $and: [
        { $or: [...dateScope("orderDate"), ...dateScope("reportAdjustment.date")] },
        ...(all ? [] : [{ $or: [{ owner: user.name }, { "reportAdjustment.owner": user.name }] }]),
      ],
    }, { projection: { orderDate: 1, customerId: 1, purchaseType: 1, status: 1, owner: 1, channel: 1, deliveryState: 1, total: 1,
      shippingFee: 1, products: 1, giftSplits: 1, haravanGiftPromotion: 1, reportAdjustment: 1 } }).toArray()
    : (await getReportData(user, { sections: ["orders"], purchaseReport: true })).orders;
  const selected = effectiveReportOrders(source).filter(order => {
    const day = reportDay(order.orderDate);
    return order.status === "Mua hàng" && (all || order.owner === user.name) && day >= from && day <= to;
  });
  const history = await loadPurchaseHistory([...new Set(selected.map(order => order.customerId).filter(Boolean))]);
  const span = (Date.parse(to) - Date.parse(from)) / dayMs + 1;
  const points = Array.from({ length: span }, (_, index) => {
    const date = new Date(Date.parse(from) + index * dayMs);
    return { label: `${date.getUTCDate()}/${date.getUTCMonth() + 1}`, total: 0, repeat: 0 };
  });
  const products = new Map<string, { name: string; sku: string; quantity: number }>();
  let total = 0, repeatTotal = 0, units = 0;
  for (const order of selected) {
    const day = reportDay(order.orderDate);
    const point = points[(Date.parse(day) - Date.parse(from)) / dayMs];
    if (!point) continue;
    total += order.total;
    point.total += order.total;
    const baseline = history.get(order.customerId);
    if (order.purchaseType === "Mua lại" || (baseline && baseline.day < day)) {
      repeatTotal += order.total;
      point.repeat += order.total;
    }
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
  }
  return { points, total, repeatTotal, orderCount: selected.length, units, period: { from, to },
    top: [...products.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name, "vi")).slice(0, 5) };
}
