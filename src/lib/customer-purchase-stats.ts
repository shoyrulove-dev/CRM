import "server-only";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { effectiveReportOrders } from "./order-report-adjustment";
import { reportDay } from "./report-filters";
import type { SalesOrder } from "./types";

export async function customerPurchaseStats(ids: string[]) {
  const totals = new Map<string, { count: number; revenue: number; first: string; last: string }>();
  if (ids.length && hasDatabase()) {
    const rows = await (await getDatabase()).collection<SalesOrder>(collections.orders).find({ customerId: { $in: ids } }, {
      projection: { customerId: 1, orderDate: 1, total: 1, shippingFee: 1, status: 1, deliveryState: 1, channel: 1, reportAdjustment: 1 },
    }).toArray();
    for (const order of effectiveReportOrders(rows)) {
      const day = reportDay(order.orderDate);
      if (order.status !== "Mua hàng" || !day) continue;
      const row = totals.get(order.customerId) ?? { count: 0, revenue: 0, first: day, last: day };
      row.count++;
      row.revenue += order.total;
      if (day < row.first) row.first = day;
      if (day > row.last) row.last = day;
      totals.set(order.customerId, row);
    }
  }
  return new Map([...totals].map(([id, row]) => [id, {
    lifetimeValue: row.revenue,
    averageOrderValue: Math.round(row.revenue / row.count),
    averagePurchaseGap: row.count > 1
      ? Math.round((Date.parse(row.last) - Date.parse(row.first)) / 86400000 / (row.count - 1) * 10) / 10 : null,
  }]));
}
