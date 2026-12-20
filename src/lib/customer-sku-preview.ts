import "server-only";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";
import { previewSkuCare, skuCareSettingsId, skuCareWorkday, skuCycleCollection, skuUsageCycle, type SkuCycleConfig } from "./sku-usage-cycle";
import { isHealthHeld, openHealthHolds } from "./health-care-hold";
import { recentSkuRepurchase, rescheduleTreatment, treatmentAlert, treatmentPlan, skuTreatmentStart, treatmentScheduleLimit, treatmentStart, usesTreatmentPlan } from "./sku-treatment-plan";
import type { SalesOrder } from "./types";
import type { Filter } from "mongodb";

export const stockReportsCollection = "customer_sku_stock_reports";
export type StockReport = { customerId: string; sku: string; reportedOn: string; remainingDays: number; recordedAt: Date; employee: string;
  mode?: "revisit" | "switch" | "issue" | "unreachable" | "resume"; revisitOn?: string; replacementSku?: string };

export function treatmentException(report: StockReport | undefined, lastOrder: string) {
  return report?.mode && report.mode !== "resume" && (report.mode === "issue" || report.reportedOn >= lastOrder) ? report : undefined;
}

export function treatmentStockReports(reports: StockReport[]) {
  const stock = new Map<string, StockReport>();
  for (const report of reports) {
    if (!report.mode) stock.set(JSON.stringify([report.customerId, report.sku]), report);
    if (report.mode === "switch" && report.replacementSku && report.remainingDays > 0) {
      stock.set(JSON.stringify([report.customerId, report.replacementSku]), { ...report, sku: report.replacementSku });
    }
  }
  return stock;
}
const purchaseFilter: Filter<SalesOrder> = { status: "Mua hàng", deliveryState: { $nin: ["returned", "not_shipped"] } };

export async function orderCareLimit(order: SalesOrder, productSku?: string) {
  const configs = await (await getDatabase()).collection<SkuCycleConfig>(skuCycleCollection).find().toArray();
  const cycles = summarizeSkuPurchases([order], new Map(configs.map(config => [config._id, config])));
  const selected = productSku && cycles.some(([sku]) => sku === productSku) ? cycles.filter(([sku]) => sku === productSku) : cycles;
  const end = selected.flatMap(([, row]) => {
    const cycle = skuUsageCycle(row.purchases);
    return cycle ? [cycle.endsOn] : [];
  }).sort()[0] || reportDay(order.orderDate);
  return end ? treatmentScheduleLimit(end) : undefined;
}

export async function customerSkuPreview(customerId: string) {
  if (!hasDatabase()) return [];
  const db = await getDatabase();
  const [orders, configs, reports, holds, settings] = await Promise.all([
    db.collection<SalesOrder>("orders").find({
      customerId, ...purchaseFilter,
    }, { projection: { id: 1, orderDate: 1, products: 1, deliveredOn: 1, code: 1, channel: 1, shippingCarrier: 1 } }).sort({ orderDate: 1, haravanCreatedAt: 1, code: 1 }).toArray(),
    db.collection<SkuCycleConfig>(skuCycleCollection).find().toArray(),
    db.collection<StockReport>(stockReportsCollection).find({ customerId }).sort({ recordedAt: 1, _id: 1 }).toArray(),
    openHealthHolds([customerId]),
    db.collection("settings").findOne({ id: skuCareSettingsId }),
  ]);
  const latest = new Map([...treatmentStockReports(reports).values()].map(report => [report.sku, report]));
  const exceptions = new Map(reports.filter(report => report.mode).map(report => [report.sku, report]));
  const configured = new Map(configs.map(config => [config._id, config]));
  const currentOrder = orders.at(-1);
  return summarizeSkuPurchases(orders, configured).map(([sku, row]) => {
    const hasUsageCycle = row.purchases.some(purchase => purchase.daysPerBox > 0);
    const newCycle = Boolean(currentOrder && usesTreatmentPlan(currentOrder));
    const correction = latest.get(sku);
    const activeCorrection = correction && (!currentOrder || correction.reportedOn >= reportDay(currentOrder.orderDate)) ? correction : undefined;
    const currentPurchases = newCycle ? row.purchases.filter(purchase => purchase.orderId === currentOrder?.id) : row.purchases;
    const cycle = hasUsageCycle ? skuUsageCycle(currentPurchases, activeCorrection) : null;
    const original = activeCorrection && !activeCorrection.mode ? skuUsageCycle(currentPurchases) : null;
    const usesTreatment = cycle && (newCycle || activeCorrection?.mode === "switch");
    const plan = usesTreatment ? treatmentPlan(sku, activeCorrection?.mode === "switch" ? activeCorrection.reportedOn : skuTreatmentStart(sku, row.last, row.deliveredOn || row.last),
      original?.endsOn ?? cycle.endsOn, row.lastQuantity, recentSkuRepurchase(row.purchases, row.lastOrderId, row.last), Boolean(activeCorrection && !original), configured.get(sku)) : [];
    const held = isHealthHeld({ customerId, productSku: sku, purpose: "Nhắc tái mua" }, holds);
    return {
      sku, name: row.name, count: row.orders.size, last: row.last, stockReport: latest.get(sku), cycle, held, hasUsageCycle,
      exception: treatmentException(exceptions.get(sku), row.last),
      steps: usesTreatment ? (activeCorrection && original ? rescheduleTreatment(plan, activeCorrection.reportedOn, cycle.endsOn) : plan)
        .map(step => ({ ...step, day: skuCareWorkday(step.day, new Set<string>(settings?.holidays ?? [])) }))
        : cycle ? previewSkuCare({ lastOrder: row.last, deliveredOn: row.deliveredOn, endsOn: cycle.endsOn,
        longTerm: configured.get(sku)?.category === "Liệu trình dài hạn", followUpDays: configured.get(sku)?.followUpDays }, settings?.steps, settings?.holidays) : [],
    };
  }).sort((a, b) => b.last.localeCompare(a.last) || a.sku.localeCompare(b.sku));
}

export function summarizeSkuPurchases(orders: (SalesOrder & { _id?: unknown })[], configured: Map<string, SkuCycleConfig>) {
  const bySku = new Map<string, { name: string; orders: Set<string>; last: string; lastOrderId: string; lastQuantity: number; deliveredOn?: string; purchases: Parameters<typeof skuUsageCycle>[0] }>();
  for (const order of orders) {
    const day = reportDay(order.orderDate);
    if (!day) continue;
    const deliveredOn = usesTreatmentPlan({ ...order, orderDate: day }) ? treatmentStart({ ...order, orderDate: day }) : order.deliveredOn;
    for (const line of order.products ?? []) {
      const sku = line.sku?.trim().toUpperCase();
      if (!sku || !(line.quantity > 0)) continue;
      const components = configured.get(sku)?.components;
      for (const part of components?.length ? components : [{ sku, quantity: 1 }]) {
        const row = bySku.get(part.sku) ?? { name: part.sku === sku ? line.name : part.sku, orders: new Set<string>(), last: "", lastOrderId: "", lastQuantity: 0, purchases: [] };
        const orderId = order.id || String(order._id);
        row.orders.add(orderId);
        if (day >= row.last) {
          row.lastQuantity = (row.lastOrderId === orderId ? row.lastQuantity : 0) + line.quantity * part.quantity;
          row.last = day;
          row.lastOrderId = orderId;
          row.deliveredOn = deliveredOn;
        }
        const config = configured.get(part.sku);
        if (config) row.purchases.push({ orderId, orderedOn: day, deliveredOn, quantity: line.quantity * part.quantity, daysPerBox: config.daysPerBox });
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
  const reports: StockReport[] = [];
  const exceptions = new Map<string, StockReport>();
  for await (const report of db.collection<StockReport>(stockReportsCollection).find(scope).sort({ recordedAt: 1, _id: 1 })) {
    if (asOf && report.reportedOn > asOf) continue;
    if (report.mode) exceptions.set(JSON.stringify([report.customerId, report.sku]), report);
    reports.push(report);
  }
  const stock = treatmentStockReports(reports);
  if (!configs.length && !stock.size) return result;
  let group: (SalesOrder & { _id: unknown })[] = [];
  const evaluate = () => {
    if (!group.length || !group[0].customerId) return;
    const id = group[0].customerId;
    const dates = summarizeSkuPurchases(group, configured).flatMap(([sku, row]) => {
      if (!row.purchases.some(purchase => purchase.daysPerBox > 0)) return [];
      const key = JSON.stringify([id, sku]);
      if (treatmentException(exceptions.get(key), row.last)) return [];
      const cycle = skuUsageCycle(row.purchases, stock.get(key));
      return cycle ? [{ sku, endsOn: cycle.endsOn }] : [];
    });
    if (dates.length) result.set(id, dates);
  };
  for await (const order of db.collection<SalesOrder>("orders").find({ ...purchaseFilter, ...scope, ...(asOf ? { orderDate: { $lte: asOf } } : {}) },
    { projection: { customerId: 1, orderDate: 1, products: 1, deliveredOn: 1, code: 1, channel: 1, shippingCarrier: 1 } }).sort({ customerId: 1, orderDate: 1, haravanCreatedAt: 1, code: 1 })) {
    if (group.length && group[0].customerId !== order.customerId) { evaluate(); group = []; }
    group.push(order);
  }
  evaluate();
  return result;
}

export async function customersBySkuDepletion(window?: string | null, selectedSku?: string | null) {
  if (!window || !["7", "14", "30", "past", "alert-30", "alert-60", "alert-90", "alert-120", "alert-180"].includes(window)) return null;
  const now = new Date(), today = reportDay(now.toISOString());
  const end = window === "past" ? today : reportDay(new Date(now.getTime() + Number(window) * 86400000).toISOString());
  const skuFilter = selectedSku?.trim().toUpperCase();
  return [...await customerDepletionDates()].filter(([, dates]) => dates.some(({ sku, endsOn }) =>
    (!skuFilter || sku === skuFilter) && (window.startsWith("alert-") ? treatmentAlert(endsOn, today) === Number(window.slice(6))
      : window === "past" ? endsOn < today : endsOn >= today && endsOn <= end)))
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
