import { reportDay, reportInRange } from "./report-filters";
import { orderRevenueShares } from "./order-report-adjustment";
import type { CareActivity, SalesOrder } from "./types";

export const customerReportViews = {
  "care-days": "Khách đã chăm theo ngày",
  "product-buyers": "Tần suất mua theo sản phẩm",
  "product-history": "Lịch sử mua theo khách",
  "sku-cycle": "Chu kỳ mua theo SKU",
  "sales-ltv12": "LTV 12 tháng theo SKU đầu tiên",
  "sales-attribution": "Doanh thu gắn với lượt chăm sóc",
  "sales-care-summary": "Doanh thu chăm sóc theo kênh và nhân viên",
  "sales-retention": "Giữ chân khách theo tháng mua đầu",
  "sales-rfm": "Xem trước phân nhóm RFM",
  "sales-review": "Đối chiếu mua lại (tạm tính)",
  "sales-orders": "Chi tiết đơn đối chiếu",
} as const;
export type CustomerReportView = keyof typeof customerReportViews;
export function isCustomerReportView(value: string | null | undefined): value is CustomerReportView {
  return !!value && Object.hasOwn(customerReportViews, value);
}

export function countDailyCare(activities: CareActivity[]) {
  const days = new Map<string, { visits: number; customers: Set<string>; contacted: Set<string> }>();
  for (const activity of activities) {
    const day = reportDay(activity.occurredAt);
    if (!day) continue;
    const row = days.get(day) ?? { visits: 0, customers: new Set<string>(), contacted: new Set<string>() };
    row.visits++;
    if (activity.customerId) {
      row.customers.add(activity.customerId);
      if (activity.contactStatus === "Liên lạc được") row.contacted.add(activity.customerId);
    }
    days.set(day, row);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a))
    .map(([day, row]) => [day, row.customers.size, row.visits, row.contacted.size]);
}

function productCodes(order: SalesOrder) {
  return new Set((order.products ?? []).map(line => line.sku?.trim().toUpperCase()).filter(Boolean));
}

export function countProductPurchases(orders: SalesOrder[]) {
  const counts = new Map<string, { customerId: string; sku: string; product: string; orders: Set<string> }>();
  for (const order of orders) {
    if (order.status !== "Mua hàng" || !order.customerId) continue;
    for (const line of order.products ?? []) {
      const sku = line.sku?.trim().toUpperCase();
      if (!sku) continue;
      const key = JSON.stringify([order.customerId, sku]);
      const row = counts.get(key) ?? { customerId: order.customerId, sku, product: line.name, orders: new Set<string>() };
      row.orders.add(order.id || order.code);
      counts.set(key, row);
    }
  }
  return [...counts.values()].map(({ orders, ...row }) => ({ ...row, times: orders.size }));
}

export type PurchaseClass = "new" | "old" | "different" | "mixed" | "unknown";
export const purchaseLabels: Record<PurchaseClass, string> = {
  new: "Chưa thấy đơn mua trước đó",
  old: "Chỉ mua sản phẩm cũ",
  different: "Chỉ mua sản phẩm mới",
  mixed: "Mua cả cũ lẫn mới",
  unknown: "Chưa đủ dữ liệu",
};

export type PurchaseBaseline = { day: string; code: string; skus: string[] };

export function classifyPurchases(orders: SalesOrder[], history = new Map<string, PurchaseBaseline>()) {
  const sorted = orders.filter(order => order.status === "Mua hàng").sort((a, b) =>
    a.orderDate.localeCompare(b.orderDate) || a.code.localeCompare(b.code, undefined, { numeric: true }) || a.id.localeCompare(b.id));
  const firstByCustomer = new Map<string, SalesOrder>();
  return sorted.map(order => {
    const first = firstByCustomer.get(order.customerId);
    const baseline = history.get(order.customerId);
    let kind: PurchaseClass = "unknown";
    if (!first && order.customerId) {
      firstByCustomer.set(order.customerId, order);
      if (order.purchaseType !== "Mua lại") kind = "new";
    } else if (first && first.purchaseType !== "Mua lại") {
      const firstCodes = productCodes(first), currentCodes = productCodes(order);
      if (firstCodes.size && currentCodes.size && first.products.every(line => line.sku?.trim()) && order.products.every(line => line.sku?.trim())) {
        const matched = [...currentCodes].filter(sku => firstCodes.has(sku)).length;
        kind = matched === 0 ? "different" : matched === currentCodes.size ? "old" : "mixed";
      }
    }
    const historical = Boolean(baseline && baseline.day < reportDay(order.orderDate));
    const useBaseline = historical && baseline && (!first || baseline.day <= reportDay(first.orderDate));
    if (useBaseline) {
      const codes = productCodes(order);
      kind = "unknown";
      if (baseline.skus.length && codes.size && order.products?.every(line => line.sku?.trim()) &&
          (!first || baseline.day !== reportDay(first.orderDate) || baseline.code === first.code)) {
        const matched = [...codes].filter(sku => baseline.skus.includes(sku)).length;
        kind = matched === 0 ? "different" : matched === codes.size ? "old" : "mixed";
      }
    }
    return { order, kind, firstCode: useBaseline ? baseline.code : first?.code || "", repeat: historical || Boolean(first) || order.purchaseType === "Mua lại", historical };
  });
}

export function periodKey(day: string, unit: string) {
  if (unit === "day") return day;
  if (unit === "year") return day.slice(0, 4);
  if (unit === "quarter") return `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
  return day.slice(0, 7);
}

export function summarizePurchases(rows: ReturnType<typeof classifyPurchases>, from: string, to: string, owner: string, unit: string) {
  const groups = new Map<string, { primary: typeof rows; sales: number }>();
  for (const row of rows) {
    const { order } = row;
    const employee = order.owner?.trim() || "Chưa phân công";
    if (!reportInRange(order.orderDate, from, to)) continue;
    const period = periodKey(reportDay(order.orderDate), unit);
    const shares = orderRevenueShares({ ...order, owner: employee });
    const allocations = new Map(shares.map(share => [share.employee, order.total * share.percent / 100]));
    for (const name of new Set(["", employee, ...allocations.keys()])) {
      if (name && owner && name !== owner) continue;
      const credited = name || owner;
      if (credited && credited !== employee && !allocations.has(credited)) continue;
      const key = JSON.stringify([period, name]);
      const group = groups.get(key) ?? { primary: [], sales: 0 };
      if (!credited || credited === employee) group.primary.push(row);
      group.sales += credited ? allocations.get(credited) || 0 : order.total;
      groups.set(key, group);
    }
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, { primary: group, sales }]) => {
    const [period, employee] = JSON.parse(key) as [string, string];
    const buyers = new Set(group.map(row => row.order.customerId).filter(Boolean));
    const newBuyers = new Set(group.filter(row => row.kind === "new").map(row => row.order.customerId));
    const previousBuyers = new Set(group.filter(row => row.repeat && row.order.customerId).map(row => row.order.customerId));
    return [
      period, employee || (owner ? "Tổng theo bộ lọc" : "Tổng toàn đội"),
      group.length, sales,
      buyers.size, newBuyers.size, buyers.size ? Math.round(newBuyers.size / buyers.size * 10000) / 100 : 0,
      previousBuyers.size, group.filter(row => row.kind === "old").length,
      group.filter(row => row.kind === "different").length, group.filter(row => row.kind === "mixed").length,
      group.filter(row => row.kind === "unknown").length,
      group.filter(row => row.repeat).reduce((sum, row) => sum + (Number(row.order.total) || 0), 0),
    ];
  });
}

export const ltvRevenueBands = [
  { key: "under-50", label: "Dưới 50 triệu", min: -Infinity, max: 50_000_000 },
  { key: "50-100", label: "50–100 triệu", min: 50_000_000, max: 100_000_000 },
  { key: "100-200", label: "100–200 triệu", min: 100_000_000, max: 200_000_000 },
  { key: "200-300", label: "200–300 triệu", min: 200_000_000, max: 300_000_000 },
  { key: "over-300", label: "Trên 300 triệu", min: 300_000_000, max: Infinity },
] as const;

export function ltvRevenueInBand(total: number, key?: string) {
  const band = ltvRevenueBands.find(item => item.key === key);
  if (!band) return true;
  if (key === "over-300") return total > 300_000_000;
  return total >= band.min && (key === "200-300" ? total <= 300_000_000 : total < band.max);
}
