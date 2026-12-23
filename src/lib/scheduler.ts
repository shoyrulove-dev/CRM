import { pauseInvalidOrderCare } from "./returned-order-care";
import { collections, ensureIndexes, reconcileCustomers } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import type { Customer, SalesOrder } from "./types";
import type { AnyBulkWriteOperation, Document } from "mongodb";
import { runCarePrograms } from "./care-programs";
import { defaultCareAutomation } from "./care-automation-defaults";
import { reconcileSkuCare } from "./sku-care-scheduler";
import { groupDailyOrderCare } from "./care-daily-group";
import { isShopeeOrder } from "./order-report-adjustment";
import { skuAfterDeliveryDay, skuCareDefaults, skuCareSettingsId, skuCycleCollection, skuUsageCycle, type SkuCycleConfig } from "./sku-usage-cycle";
import { treatmentScheduleLimit, usesTreatmentPlan } from "./sku-treatment-plan";
import { summarizeSkuPurchases } from "./customer-sku-preview";
import { reportDay } from "./report-filters";
import { occasionExpirationCutoff, occasionSources } from "./care-occasion";


const fixedHolidays = [
  { month: 1, day: 1, purpose: "Chúc mừng năm mới" },
  { month: 3, day: 8, purpose: "Chúc mừng ngày Quốc tế Phụ nữ" },
  { month: 4, day: 30, purpose: "Chăm sóc khách hàng dịp lễ 30/4" },
  { month: 5, day: 1, purpose: "Chăm sóc khách hàng dịp Quốc tế Lao động" },
  { month: 9, day: 2, purpose: "Chăm sóc khách hàng dịp Quốc khánh" },
  { month: 10, day: 20, purpose: "Chúc mừng ngày Phụ nữ Việt Nam" },
  { month: 12, day: 25, purpose: "Chúc mừng Giáng sinh" },
] as const;

const lunarNewYear: Record<number, string> = {
  2026: "02-17",
  2027: "02-06",
  2028: "01-26",
  2029: "02-13",
  2030: "02-03",
  2031: "01-23",
  2032: "02-11",
};

function localDue(year: number, month: number, day: number) {
  return new Date(
    `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T09:00:00+07:00`,
  );
}

function upcomingDates(
  month: number,
  day: number,
  now: Date,
  horizonDays = 0,
) {
  const localYear = Number(
    new Intl.DateTimeFormat("en", {
      year: "numeric",
      timeZone: "Asia/Bangkok",
    }).format(now),
  );
  return [
    localDue(localYear, month, day),
    localDue(localYear + 1, month, day),
  ].filter(
    (due) =>
      due.getTime() >= now.getTime() - 86400000 &&
      due.getTime() <= now.getTime() + horizonDays * 86400000,
  );
}

export async function runScheduler() {
  if (!hasDatabase()) return { source: "demo", created: 0, overdue: 0 };
  await ensureIndexes();
  const db = await getDatabase();
  const now = new Date();
  const lockId = "care-scheduler";
  const lock = await db
    .collection(collections.jobLocks)
    .findOneAndUpdate(
      {
        _id: lockId as never,
        $or: [{ expiresAt: { $lte: now } }, { expiresAt: { $exists: false } }],
      },
      {
        $set: {
          expiresAt: new Date(now.getTime() + 4 * 60 * 1000),
          acquiredAt: now,
        },
      },
      { upsert: true, returnDocument: "after" },
    )
    .catch((error) => {
      if ((error as { code?: number }).code === 11000) return null;
      throw error;
    });
  if (!lock)
    return { source: "mongodb", skipped: "locked", created: 0, overdue: 0 };

  const startedAt = new Date();
  let created = 0,
    birthdayCreated = 0,
    holidayCreated = 0;
  try {
    await runCarePrograms();
    const settings = db.collection(collections.settings);
    const [savedAutomation, skuCareSettings] = await Promise.all([
      settings.findOne({ id: "care_automation" }), settings.findOne({ id: skuCareSettingsId }),
    ]);
    const automation = { ...defaultCareAutomation, ...savedAutomation };
    const activeRules = automation.orders ? automation.orderRules as Array<{ offset: number; purpose: string; channel: string }> : [];
    const b1 = (skuCareSettings?.steps as typeof skuCareDefaults | undefined)?.find(step => step.step === "B1") ?? skuCareDefaults[0];
    const b1Holidays = new Set<string>(skuCareSettings?.holidays ?? []);
    const isLegacyFollowUp = (rule: typeof activeRules[number]) => rule.offset === 7 && /khảo sát|hỏi thăm/i.test(rule.purpose);
    const legacyFollowUp = activeRules.find(isLegacyFollowUp);
    const newOrderRules = automation.orders && !legacyFollowUp ? [...activeRules, b1] : activeRules;
    // All customers share the same calendar dates; construct them once per run.
    const localYear = Number(new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Asia/Bangkok" }).format(now));
    const sharedHolidays = fixedHolidays.flatMap((holiday) => upcomingDates(holiday.month, holiday.day, now).map((due) => ({ due, purpose: holiday.purpose as string, key: `${holiday.month}-${holiday.day}` })));
    for (const year of [localYear, localYear + 1]) {
      const lunar = lunarNewYear[year];
      if (lunar) {
        const [month, day] = lunar.split("-").map(Number);
        sharedHolidays.push(...upcomingDates(month, day, now).filter((due) => due.getFullYear() === year).map((due) => ({ due, purpose: "Chúc Tết khách hàng", key: "tet" })));
      }
    }
    const recentOrderDate = new Date(now.getTime() - 90 * 86400000)
      .toISOString()
      .slice(0, 10);
    const customers = (await db
      .collection(collections.customers)
      .find({}, { projection: { _id: 0 } })
      .toArray()) as unknown as Customer[];
    const customerMap = new Map(customers.map((customer) => [customer.id, customer]));
    const customizedTasks = new Set((await db.collection(collections.careTasks)
      .find({ $or: [{ scheduleCustomized: true }, { skuCareStep: "B1", status: "done" }] }, { projection: { id: 1 } }).toArray()).map((task) => task.id));
    const orderOperations: AnyBulkWriteOperation<Document>[] = [];
    const birthdayOperations: AnyBulkWriteOperation<Document>[] = [];
    const holidayOperations: AnyBulkWriteOperation<Document>[] = [];
    const salesOrders = (await db
      .collection(collections.orders)
      .find(
        { status: "Mua hàng", deliveryState: { $nin: ["returned", "not_shipped"] } },
        { projection: { _id: 0 } },
      ).sort({ orderDate: 1, haravanCreatedAt: 1, code: 1 })
      .toArray()) as unknown as SalesOrder[];
    const skuConfigs = await db.collection<SkuCycleConfig>(skuCycleCollection).find().toArray();
    const configsBySku = new Map(skuConfigs.map(config => [config._id, config]));
    const today = reportDay(now.toISOString());
    const inactivityCutoff = reportDay(new Date(now.getTime() - 180 * 86400000).toISOString());
    const latestPurchaseDays = new Map<string, string>();
    for (const order of salesOrders) {
      const day = reportDay(order.orderDate);
      if (day && day <= today && day > (latestPurchaseDays.get(order.customerId) ?? "")) {
        latestPurchaseDays.set(order.customerId, day);
      }
    }
    const archived = new Set<string>();
    const archiveIds: string[] = [];
    const reactivateIds: string[] = [];
    for (const customer of customers) {
      const lastPurchase = latestPurchaseDays.get(customer.id);
      if (lastPurchase && lastPurchase >= inactivityCutoff) {
        if (customer.inactivityArchivedAt) reactivateIds.push(customer.id);
        delete customer.inactivityArchivedAt;
      } else if (lastPurchase || customer.inactivityArchivedAt) {
        if (!customer.inactivityArchivedAt) archiveIds.push(customer.id);
        customer.inactivityArchivedAt ||= now.toISOString();
        archived.add(customer.id);
      }
    }
    const customerCollection = db.collection(collections.customers);
    if (archiveIds.length) await customerCollection.updateMany(
      { id: { $in: archiveIds }, inactivityArchivedAt: { $exists: false } },
      { $set: { inactivityArchivedAt: now.toISOString(), nextCare: "", status: "done" } },
    );
    if (reactivateIds.length) await customerCollection.updateMany(
      { id: { $in: reactivateIds } }, { $unset: { inactivityArchivedAt: "" } },
    );
    if (archived.size) await db.collection(collections.careTasks).updateMany(
      { customerId: { $in: [...archived] }, $or: [
        { status: { $in: ["due", "overdue"] } }, { status: "paused", groupedInto: { $type: "string" } },
      ] },
      { $set: { status: "paused", archivedAt: now.toISOString(), pauseReason: "Quá 180 ngày chưa mua lại" },
        $unset: { groupedInto: "", groupedPurposes: "" } },
    );
    const timedSkus = new Set(skuConfigs.filter(row => row.daysPerBox > 0).map(row => row._id));
    for (const row of skuConfigs) if (row.components?.some(part => timedSkus.has(part.sku))) timedSkus.add(row._id);
    const anonymousCustomerIds = new Set(customers.filter(customer => customer.name?.trim() === "Khách Haravan" && !customer.phone?.trim()).map(customer => customer.id));
    const sheetOrders = new Set(salesOrders.filter(order => usesTreatmentPlan(order) && !anonymousCustomerIds.has(order.customerId) &&
      order.products?.some(line => timedSkus.has(line.sku?.trim().toUpperCase()))).map(order => order.id));
    const previouslyBought = new Map<string, Map<string, string>>();
    const orderLimits = new Map<string, string>();
    const currentOrders = new Map(salesOrders.map(order => [order.customerId, order]));
    for (const order of salesOrders) {
      const customer = customerMap.get(order.customerId);
      if (!customer || customer.doNotContact || customer.carePausedReason || customer.inactivityArchivedAt) continue;
      const seen = previouslyBought.get(order.customerId) ?? new Map<string, string>();
      const skus = (order.products ?? []).map(line => line.sku?.trim().toUpperCase());
      const repeatSameSku = skus.length > 0 && skus.every(sku => sku && seen.has(sku) &&
        Date.parse(order.orderDate) - Date.parse(seen.get(sku)!) <= 30 * 86400000);
      for (const sku of skus) if (sku) seen.set(sku, order.orderDate);
      previouslyBought.set(order.customerId, seen);
      const current = currentOrders.get(order.customerId)!;
      if (usesTreatmentPlan(current) && current.id !== order.id) continue;
      if (order.orderDate < recentOrderDate) continue;
      if (sheetOrders.has(order.id)) continue;
      const endsOn = summarizeSkuPurchases([order], configsBySku)
        .map(([, row]) => skuUsageCycle(row.purchases)?.endsOn).filter((day): day is string => Boolean(day)).sort()[0] || reportDay(order.orderDate);
      const limit = treatmentScheduleLimit(endsOn);
      orderLimits.set(order.id, limit);
      const newFollowUp = order.orderDate >= "2026-12-07";
      for (const rule of newFollowUp ? newOrderRules : activeRules) {
        const useB1 = newFollowUp && (rule === legacyFollowUp || rule === b1);
        if (customer.careCallSuppressed && customer.contactRefusalReason !== "zalo-only" && (useB1 ? b1.channel : rule.channel) === "Gọi điện") continue;
        const due = useB1
          ? new Date(`${skuAfterDeliveryDay(order.orderDate, order.deliveredOn, b1.offset, b1Holidays)}T09:00:00+07:00`)
          : new Date(`${order.orderDate}T09:00:00+07:00`);
        if (!useB1) due.setUTCDate(due.getUTCDate() + rule.offset);
        const dueDay = reportDay(due.toISOString());
        if (dueDay > today || dueDay > limit) continue;
        if (automation.activeFrom && due.toISOString() < automation.activeFrom) continue;
        if (customer.careResumedAt && due.toISOString() < customer.careResumedAt) continue;
        const id = `AUTO-${order.id}-${rule.offset}-${rule.purpose.slice(0, 8).replace(/\s/g, "")}`;
        if (customizedTasks.has(id)) continue;
        if (useB1) orderOperations.push({ updateOne: { filter: { id, status: "paused", pauseReason: "Đơn không còn đủ điều kiện chăm sóc" },
          update: { $set: { status: "due" }, $unset: { pauseReason: "" } } } });
        if (repeatSameSku && (useB1 || ([7, 14].includes(rule.offset) && /khảo sát|hỏi thăm/i.test(rule.purpose)))) {
          const pauseReason = "Khách mua lại cùng SKU";
          orderOperations.push({ updateOne: { filter: { id, $or: [{ status: { $in: ["due", "overdue"] } }, { groupedInto: { $type: "string" } }] },
            update: { $set: { status: "paused", pauseReason }, $unset: { groupedInto: "", groupedPurposes: "" } } } });
          continue;
        }
        orderOperations.push({
          updateOne: {
            filter: { id },
            update: {
            $set: {
              customerId: order.customerId,
              customer: customer.name,
              phone: customer.phone,
              purpose: useB1 ? b1.purpose : rule.purpose,
              owner: isShopeeOrder(order.channel) ? order.reportAdjustment?.owner || "Chưa phân công" : order.owner || customer.owner,
              dueAt: due.toISOString(),
              scheduleLimit: limit,
              channel: customer.contactRefusalReason === "zalo-only" ? "Zalo" : useB1 ? b1.channel : rule.channel,
              ...(useB1 ? { skuCareStep: "B1" } : {}),
              orderId: order.id,
              updatedAt: now.toISOString(),
            },
            $setOnInsert: {
              id,
              status: "due",
              source: "order-rule",
              createdAt: now.toISOString(),
            },
            },
            upsert: true,
          },
        });
      }
    }
    for (const customer of customers) {
      if (customer.doNotContact || customer.carePausedReason || customer.inactivityArchivedAt) continue;
      if (automation.birthdays && customer.birthDate) {
        const match = customer.birthDate.match(/^(?:\d{4})-(\d{2})-(\d{2})$/);
        if (match)
          for (const due of upcomingDates(
            Number(match[1]),
            Number(match[2]),
            now,
          )) {
            if (automation.activeFrom && due.toISOString() < automation.activeFrom) continue;
            const year = due.getFullYear();
            const id = `AUTO-BIRTHDAY-${customer.id}-${year}`;
            birthdayOperations.push({
              updateOne: {
                filter: { id },
                update: {
                $setOnInsert: {
                  id,
                  customerId: customer.id,
                  customer: customer.name,
                  phone: customer.phone,
                  purpose: "Chúc mừng sinh nhật khách hàng",
                  owner: customer.owner,
                  dueAt: due.toISOString(),
                  channel: "Zalo",
                  status: "due",
                  recurrence: "yearly",
                  source: "birthday",
                  createdAt: now.toISOString(),
                },
                },
                upsert: true,
              },
            });
          }
      }
      for (const holiday of automation.holidays ? sharedHolidays : []) {
        if (automation.activeFrom && holiday.due.toISOString() < automation.activeFrom) continue;
        const year = holiday.due.getFullYear();
        const id = `AUTO-HOLIDAY-${holiday.key}-${customer.id}-${year}`;
        holidayOperations.push({
          updateOne: {
            filter: { id },
            update: {
            $setOnInsert: {
              id,
              customerId: customer.id,
              customer: customer.name,
              phone: customer.phone,
              purpose: holiday.purpose,
              owner: customer.owner,
              dueAt: holiday.due.toISOString(),
              channel: "Zalo",
              status: "due",
              recurrence: "yearly",
              source: "holiday",
              createdAt: now.toISOString(),
            },
            },
            upsert: true,
          },
        });
      }
    }
    async function runBulk(operations: AnyBulkWriteOperation<Document>[]) {
      let upserted = 0;
      for (let offset = 0; offset < operations.length; offset += 500) {
        const result = await db
          .collection(collections.careTasks)
          .bulkWrite(operations.slice(offset, offset + 500), { ordered: false });
        upserted += result.upsertedCount;
      }
      return upserted;
    }
    [created, birthdayCreated, holidayCreated] = await Promise.all([
      runBulk(orderOperations),
      runBulk(birthdayOperations),
      runBulk(holidayOperations),
    ]);
    const skuCareCreated = automation.orders ? await reconcileSkuCare(salesOrders.filter(order => !anonymousCustomerIds.has(order.customerId)), customerMap, now) : 0;
    if (orderLimits.size) {
      const byLimit = new Map<string, string[]>();
      for (const [orderId, limit] of orderLimits) {
        const ids = byLimit.get(limit) ?? [];
        ids.push(orderId);
        byLimit.set(limit, ids);
      }
      await runBulk([...byLimit].map(([limit, ids]) => ({ updateMany: {
        filter: { source: "order-rule", orderId: { $in: ids }, status: { $in: ["due", "overdue"] }, dueAt: { $gte: new Date(Date.parse(`${limit}T00:00:00+07:00`) + 86400000).toISOString() } },
        update: { $set: { status: "paused", pauseReason: "Đã qua giới hạn 180 ngày sau liệu trình" } },
      } })));
    }
    const supersededOrderIds = salesOrders.filter(order => {
      const current = currentOrders.get(order.customerId)!;
      return usesTreatmentPlan(current) && current.id !== order.id;
    }).map(order => order.id);
    if (automation.orders && supersededOrderIds.length) await db.collection(collections.careTasks).updateMany(
      { source: { $in: ["order-rule", "manual"] }, occasion: { $exists: false },
        orderId: { $in: supersededOrderIds }, status: { $in: ["due", "overdue"] } },
      { $set: { status: "paused", pauseReason: "Đã có đơn mới", skuCareClosedByPurchase: true }, $unset: { groupedInto: "", groupedPurposes: "" } });
    if (automation.orders && sheetOrders.size) await db.collection(collections.careTasks).updateMany({ source: "order-rule", orderId: { $in: [...sheetOrders] },
      scheduleCustomized: { $ne: true }, $or: [{ status: { $in: ["due", "overdue"] } }, { status: "paused", groupedInto: { $type: "string" } }] },
      { $set: { status: "paused", pauseReason: "Đã dùng lịch theo liệu trình" }, $unset: { groupedInto: "", groupedPurposes: "" } });
    await db.collection(collections.careTasks).updateMany({ skuCareStep: "B1", source: "order-rule", scheduleCustomized: { $ne: true },
      orderId: { $nin: salesOrders.map(order => order.id) }, $or: [{ status: { $in: ["due", "overdue"] } }, { groupedInto: { $type: "string" } }] },
      { $set: { status: "paused", pauseReason: "Đơn không còn đủ điều kiện chăm sóc" }, $unset: { groupedInto: "", groupedPurposes: "" } });
    await pauseInvalidOrderCare(db);
    await groupDailyOrderCare(db, new Set(salesOrders.filter(order => isShopeeOrder(order.channel)).map(order => order.id)), anonymousCustomerIds);
    created += birthdayCreated + holidayCreated + skuCareCreated;
    await db.collection(collections.careTasks).updateMany(
      { dueAt: { $lte: occasionExpirationCutoff(now.getTime()) }, $and: [
        { $or: [{ status: { $in: ["due", "overdue"] } }, { status: "paused", groupedInto: { $type: "string" } }] },
        { $or: [{ source: { $in: occasionSources } }, { occasion: { $type: "string" } }] },
      ] },
      { $set: { status: "missed", updatedAt: now.toISOString() }, $unset: { groupedInto: "", groupedPurposes: "" } },
    );
    const reconciliation = await reconcileCustomers();
    const outcome = {
      source: "mongodb",
      created,
      birthdayCreated,
      holidayCreated,
      skuCareCreated,
      overdue: 0,
      customersUpdated: reconciliation.updated,
    };
    await db.collection(collections.jobRuns).insertOne({
      job: lockId,
      startedAt,
      finishedAt: new Date(),
      status: "success",
      ...outcome,
    });
    return outcome;
  } catch (error) {
    await db.collection(collections.jobRuns).insertOne({
      job: lockId,
      startedAt,
      finishedAt: new Date(),
      status: "failed",
      error: error instanceof Error ? error.message : "Unknown error",
    });
    throw error;
  } finally {
    await db
      .collection(collections.jobLocks)
      .deleteOne({ _id: lockId as never });
  }
}
