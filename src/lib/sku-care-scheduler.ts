import type { AnyBulkWriteOperation, Document } from "mongodb";
import { createHash } from "node:crypto";
import { writeAudit } from "./audit";
import { collections } from "./data-store";
import { stockReportsCollection, summarizeSkuPurchases, treatmentException, treatmentStockReports, type StockReport } from "./customer-sku-preview";
import { openHealthHolds } from "./health-care-hold";
import { getDatabase } from "./mongodb";
import { isShopeeOrder } from "./order-report-adjustment";
import { reportDay } from "./report-filters";
import { rescheduleTreatment, treatmentPlan, treatmentPlanStart, treatmentScheduleLimit } from "./sku-treatment-plan";
import { groupSkuReminderPreview, previewSkuCare, skuCareSettingsId, skuCareWorkday, skuCycleCollection, skuUsageCycle, type SkuCycleConfig } from "./sku-usage-cycle";
import type { Customer, SalesOrder } from "./types";

const source = "sku-cycle";
const obsoleteReason = "Chu kỳ sản phẩm đã thay đổi";

export async function reconcileSkuCare(orders: SalesOrder[], customers: Map<string, Customer>, now: Date) {
  const db = await getDatabase();
  const tasks = db.collection(collections.careTasks);
  const today = reportDay(now.toISOString());
  const catchUpFrom = reportDay(new Date(now.getTime() - 7 * 86400000).toISOString());
  const [configs, settings, existing, staff, groups] = await Promise.all([
    db.collection<SkuCycleConfig>(skuCycleCollection).find().toArray(),
    db.collection(collections.settings).findOne({ id: skuCareSettingsId }),
    tasks.find({ source }, { projection: { id: 1, status: 1, customerId: 1, dueAt: 1, scheduleCustomized: 1, skuCareItems: 1, pauseReason: 1, groupedInto: 1 } }).toArray(),
    db.collection(collections.users).find({ role: { $in: ["care", "sales"] }, active: true, archivedAt: { $exists: false }, mustChangePassword: { $ne: true } },
      { projection: { name: 1, groupId: 1 } }).sort({ name: 1, _id: 1 }).toArray(),
    db.collection(collections.permissionGroups).find({ permissions: { $all: ["care", "customers"] } }, { projection: { id: 1 } }).toArray(),
  ]);
  const allowedGroups = new Set(groups.map(group => group.id));
  const eligible = [...new Set<string>(staff.filter(user => !user.groupId || allowedGroups.has(user.groupId)).map(user => user.name).filter(Boolean))];
  const unassigned = (owner?: string) => !owner?.trim() || owner === "Chưa phân công";
  let nextOwner = eligible.length ? await db.collection(collections.auditLogs).countDocuments({ action: "assign", "after.reason": "sku-care-round-robin" }) : 0;
  const configured = new Map(configs.map(row => [row._id, row]));
  const existingById = new Map(existing.map(task => [task.id, task]));
  const ordersByCustomer = new Map<string, SalesOrder[]>();
  for (const order of orders) {
    const list = ordersByCustomer.get(order.customerId) ?? [];
    list.push(order);
    ordersByCustomer.set(order.customerId, list);
  }
  const ids = [...ordersByCustomer.keys()];
  const [holds, reports] = await Promise.all([
    openHealthHolds(ids),
    db.collection<StockReport>(stockReportsCollection).find({ customerId: { $in: ids } }).sort({ recordedAt: 1, _id: 1 }).toArray(),
  ]);
  const stock = treatmentStockReports(reports);
  const exceptions = new Map(reports.filter(row => row.mode).map(row => [JSON.stringify([row.customerId, row.sku]), row]));
  const desired = new Set<string>();
  const latestByCustomer = new Map<string, Map<string, string>>();
  const currentOrderByCustomer = new Map<string, string>();
  const updates: AnyBulkWriteOperation<Document>[] = [];
  for (const [customerId, purchases] of ordersByCustomer) {
    const customer = customers.get(customerId);
    if (!customer || customer.doNotContact || customer.carePausedReason) continue;
    const pending: Array<{ sku: string; name: string; endsOn: string; orderId: string; remindOn: string; channel: string; purpose: string; title?: string }> = [];
    const taskUpdates: Array<{ owner: string }> = [];
    const future: Array<{ step: string; items: typeof pending; day: string }> = [];
    const purchasesById = new Map(purchases.map(order => [order.id, order]));
    const newReminders = new Map<string, typeof pending[number]>();
    const holidays = new Set<string>(settings?.holidays ?? []);
    const skuPurchases = summarizeSkuPurchases(purchases, configured);
    const latestOrder = purchases.at(-1)!;
    const usesCurrentCycle = latestOrder.orderDate >= treatmentPlanStart;
    if (usesCurrentCycle) currentOrderByCustomer.set(customerId, latestOrder.id);
    const currentSteps = new Map<string, Array<{ step: string; item: typeof pending[number] }>>();
    latestByCustomer.set(customerId, new Map(skuPurchases.map(([sku, row]) => [sku, row.lastOrderId])));
    for (const [sku, row] of skuPurchases) {
      if (holds.has(JSON.stringify([customerId, sku]))) continue;
      const config = configured.get(sku);
      if (!config || config.daysPerBox <= 0) continue;
      const savedCorrection = stock.get(JSON.stringify([customerId, sku]));
      const correction = savedCorrection && (!usesCurrentCycle || savedCorrection.reportedOn >= reportDay(latestOrder.orderDate)) ? savedCorrection : undefined;
      if (usesCurrentCycle && row.lastOrderId !== latestOrder.id && correction?.mode !== "switch") continue;
      const cyclePurchases = usesCurrentCycle ? row.purchases.filter(purchase => purchase.orderId === latestOrder.id) : row.purchases;
      const cycle = skuUsageCycle(cyclePurchases, correction);
      if (!cycle) continue;
      const exception = treatmentException(exceptions.get(JSON.stringify([customerId, sku])), row.last);
      if (exception) {
        if (exception.mode === "revisit" && exception.revisitOn) plan(`LT-hen-${exception.revisitOn}`, [{ sku, name: row.name,
          endsOn: cycle.endsOn, orderId: row.lastOrderId, remindOn: exception.revisitOn, channel: "Gọi điện", purpose: "Hỏi thăm theo ngày khách hẹn" }]);
        if (exception.mode === "unreachable") {
          const remindOn = exception.reportedOn < today ? today : exception.reportedOn;
          plan(`LT-tin-nhan-${exception.reportedOn}`, [{ sku, name: row.name, endsOn: cycle.endsOn, orderId: row.lastOrderId,
            remindOn, channel: "Zalo", purpose: "Gửi tin nhắn hỏi thăm khách chưa nghe máy" }]);
        }
        continue;
      }
      const newPlan = row.last >= treatmentPlanStart || correction?.mode === "switch";
      const start = correction?.mode === "switch" ? correction.reportedOn : row.deliveredOn || row.last;
      const originalCycle = correction && !correction.mode ? skuUsageCycle(cyclePurchases) : null;
      const treatmentSteps = newPlan ? treatmentPlan(sku, start, originalCycle?.endsOn ?? cycle.endsOn, row.lastQuantity,
        row.orders.size > 1, Boolean(correction && !originalCycle)) : [];
      const steps = newPlan ? correction && originalCycle ? rescheduleTreatment(treatmentSteps, correction.reportedOn, cycle.endsOn) : treatmentSteps : previewSkuCare({ lastOrder: row.last, deliveredOn: row.deliveredOn, endsOn: cycle.endsOn,
        longTerm: config.category === "Liệu trình dài hạn", followUpDays: config.followUpDays }, settings?.steps, settings?.holidays);
      for (const step of steps) {
        const item = { sku, name: row.name, endsOn: cycle.endsOn, orderId: correction?.mode === "switch" && usesCurrentCycle ? latestOrder.id : row.lastOrderId, remindOn: newPlan ? skuCareWorkday(step.day, holidays) : step.day, channel: step.channel, purpose: step.purpose,
          ...("title" in step && typeof step.title === "string" ? { title: step.title } : {}) };
        if (usesCurrentCycle && newPlan) {
          const steps = currentSteps.get(sku) ?? [];
          steps.push({ step: step.step, item });
          currentSteps.set(sku, steps);
        } else if (step.step === "B3" && newPlan) {
          const current = newReminders.get(row.lastOrderId);
          if (!current || item.endsOn < current.endsOn || (item.endsOn === current.endsOn && item.remindOn < current.remindOn)) newReminders.set(row.lastOrderId, item);
        } else if (step.step === "B3") pending.push(item);
        else if (step.step !== "B1") plan(step.step, [item]);
      }
    }
    const leadingSteps = [...currentSteps.values()].sort((left, right) =>
      left.at(-1)!.item.remindOn.localeCompare(right.at(-1)!.item.remindOn) || left[0].item.sku.localeCompare(right[0].item.sku))[0] ?? [];
    const stepsByDay = new Map(leadingSteps.map(row => [row.item.remindOn, row]));
    for (const { step, item } of stepsByDay.values()) plan(step, [item]);
    pending.push(...newReminders.values());
    const bySku = new Map(pending.map(item => [item.sku, item]));
    const shopeePending = pending.filter(item => isShopeeOrder(purchasesById.get(item.orderId)?.channel));
    const otherPending = pending.filter(item => !isShopeeOrder(purchasesById.get(item.orderId)?.channel));
    for (const list of [shopeePending, otherPending]) {
      for (const group of groupSkuReminderPreview(list)) plan("B3", group.skus.map(sku => bySku.get(sku)!));
    }
    future.sort((a, b) => a.day.localeCompare(b.day) || a.step.localeCompare(b.step));
    for (const row of future) {
      if (plan(row.step, row.items, true)) break;
    }
    if (taskUpdates.length && unassigned(customer.owner) && eligible.length) {
      const customerCollection = db.collection(collections.customers);
      const owner = eligible[nextOwner % eligible.length];
      const result = await customerCollection.updateOne({ id: customerId, owner: customer.owner ?? null,
        doNotContact: { $ne: true }, carePausedReason: { $in: [null, ""] } }, { $set: { owner, ownerSource: "auto-care", updatedAt: now.toISOString() } });
      if (result.modifiedCount) {
        nextOwner++;
        await writeAudit(null, "assign", "customer", customerId, { owner: customer.owner }, { owner, reason: "sku-care-round-robin" });
      }
      const currentOwner = result.modifiedCount ? owner : (await customerCollection.findOne({ id: customerId }, { projection: { owner: 1 } }))?.owner;
      for (const task of taskUpdates) task.owner = currentOwner || "Chưa phân công";
    }

    function plan(step: string, items: typeof pending, createUpcoming = false) {
      const lead = [...items].sort((a, b) => a.remindOn.localeCompare(b.remindOn))[0];
      if (customer!.careCallSuppressed && lead.channel === "Gọi điện") return;
      const scheduleLimit = treatmentScheduleLimit(lead.endsOn);
      if (lead.remindOn > scheduleLimit) return;
      const id = `SKU-${createHash("sha256").update(JSON.stringify([customerId, step, items.map(item => [item.sku, item.orderId]).sort()])).digest("hex").slice(0, 32)}`;
      const previous = existingById.get(id);
      if (lead.remindOn > today && !createUpcoming) {
        future.push({ step, items, day: lead.remindOn });
        return;
      }
      desired.add(id);
      if (previous?.status === "done") return;
      if (previous?.scheduleCustomized ||
          (previous?.status === "paused" && !previous.groupedInto && previous.pauseReason !== obsoleteReason) ||
          (!previous && (lead.remindOn < catchUpFrom || (lead.remindOn < today && !usesCurrentCycle)))) return;
      const dueAt = step.startsWith("LT-tin-nhan-") && previous?.dueAt
        ? previous.dueAt : new Date(`${lead.remindOn}T09:00:00+07:00`).toISOString();
      if (customer!.careResumedAt && dueAt < customer!.careResumedAt) return;
      const sourceOrder = purchasesById.get(lead.orderId);
      const shopee = isShopeeOrder(sourceOrder?.channel);
      const owner = shopee ? sourceOrder?.reportAdjustment?.owner || "Chưa phân công" : customer!.owner || "Chưa phân công";
      const values = { customerId, customer: customer!.name, phone: customer!.phone, owner, source, dueAt, scheduleLimit,
        channel: lead.channel, purpose: lead.purpose, ...(lead.title ? { title: lead.title } : {}), skuCareStep: step, productSku: lead.sku, productName: items.map(item => item.name).join(", "),
        orderId: lead.orderId, skuCareItems: items.map(({ sku, endsOn, orderId }) => ({ sku, endsOn, orderId })) };
      if (!previous) {
        const insert = { id, ...values, status: lead.remindOn < today ? "overdue" : "due", createdAt: now.toISOString() };
        if (!shopee) taskUpdates.push(insert);
        updates.push({ updateOne: { filter: { id }, update: { $setOnInsert: insert }, upsert: true } });
      } else {
        const update = { ...values, status: previous.groupedInto ? "paused" : dueAt < now.toISOString() ? "overdue" : "due" };
        if (!shopee) taskUpdates.push(update);
        updates.push({ updateOne: { filter: { id, scheduleCustomized: { $ne: true }, $or: [{ status: { $in: ["due", "overdue"] } }, { status: "paused", pauseReason: obsoleteReason }, { status: "paused", groupedInto: { $type: "string" } }] },
          update: { $set: update, $unset: { pauseReason: "", skuCareClosedByPurchase: "" } } } });
      }
      return true;
    }
  }
  for (const task of existing) {
    const currentOrder = currentOrderByCustomer.get(task.customerId);
    const superseded = Boolean(currentOrder && task.skuCareItems?.some((item: { orderId: string }) => item.orderId !== currentOrder));
    if (desired.has(task.id) || (task.scheduleCustomized && !superseded) || (!task.groupedInto && !["due", "overdue"].includes(task.status))) continue;
    const latest = latestByCustomer.get(task.customerId);
    const closedByPurchase = superseded || Boolean(latest && task.skuCareItems?.some(({ sku, orderId }: { sku: string; orderId: string }) =>
      latest.has(sku) && latest.get(sku) !== orderId && ordersByCustomer.get(task.customerId)?.some(order => order.id === orderId)));
    updates.push({ updateOne: { filter: { id: task.id, status: task.status, ...(superseded ? {} : { scheduleCustomized: { $ne: true } }) },
      update: { $set: { status: "paused", pauseReason: obsoleteReason, skuCareClosedByPurchase: closedByPurchase, updatedAt: now.toISOString() }, $unset: { groupedInto: "", groupedPurposes: "" } } } });
  }
  let created = 0;
  for (let offset = 0; offset < updates.length; offset += 500) {
    created += (await tasks.bulkWrite(updates.slice(offset, offset + 500), { ordered: false })).upsertedCount;
  }
  return created;
}
