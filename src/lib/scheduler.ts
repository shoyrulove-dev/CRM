import { collections, ensureIndexes, reconcileCustomers } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import type { Customer, SalesOrder } from "./types";
import type { AnyBulkWriteOperation, Document } from "mongodb";
import { runCarePrograms } from "./care-programs";
import { defaultCareAutomation } from "./care-automation-defaults";
import { reconcileSkuCare } from "./sku-care-scheduler";
import { groupDailyOrderCare } from "./care-daily-group";
import { writeAudit } from "./audit";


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
  horizonDays = 60,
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
    const savedAutomation = await db.collection(collections.settings).findOne({ id: "care_automation" });
    const automation = { ...defaultCareAutomation, ...savedAutomation };
    const activeRules = automation.orders ? automation.orderRules as Array<{ offset: number; purpose: string; channel: string }> : [];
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
      .find({ scheduleCustomized: true }, { projection: { id: 1 } }).toArray()).map((task) => task.id));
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
    const shopeeOwner = await db.collection(collections.users).findOne({ id: "NV-4233ee78-1540-4ea1-9fea-abe82ad8fdbb", active: true,
      archivedAt: { $exists: false } }, { projection: { name: 1 } });
    if (shopeeOwner?.name) {
      const shopeeOrders = salesOrders.filter(order => order.channel?.trim().toLowerCase() === "shopee");
      for (const id of new Set(shopeeOrders.map(order => order.customerId))) {
        const customer = customerMap.get(id);
        if (!customer) continue;
        const result = await db.collection(collections.customers).updateOne({ id, owner: customer.owner ?? null,
          $or: [{ owner: { $ne: shopeeOwner.name } }, { ownerSource: { $ne: "shopee-care" } }] },
          { $set: { owner: shopeeOwner.name, ownerSource: "shopee-care", updatedAt: now.toISOString() } });
        if (result.modifiedCount) await writeAudit(null, "assign", "customer", id, { owner: customer.owner }, { owner: shopeeOwner.name, reason: "Shopee" });
        if (result.matchedCount || customer.owner === shopeeOwner.name) customer.owner = shopeeOwner.name;
      }
      const orderOwners = new Map(shopeeOrders.map(order => [order.id, customerMap.get(order.customerId)?.owner]));
      const assigned = shopeeOrders.filter(order => orderOwners.get(order.id) === shopeeOwner.name);
      for (const order of assigned) order.owner = shopeeOwner.name;
      if (assigned.length) await db.collection(collections.careTasks).updateMany({
        $or: [{ orderId: { $in: assigned.map(order => order.id) } }, { orderCode: { $in: assigned.map(order => order.code).filter(Boolean) } }],
        status: { $in: ["due", "overdue", "paused"] }, archivedAt: { $exists: false }, owner: { $ne: shopeeOwner.name },
      }, { $set: { owner: shopeeOwner.name, updatedAt: now.toISOString() } });
    }
    const previouslyBought = new Map<string, Set<string>>();
    for (const order of salesOrders) {
      const customer = customerMap.get(order.customerId);
      if (!customer || customer.doNotContact || customer.carePausedReason) continue;
      const seen = previouslyBought.get(order.customerId) ?? new Set<string>();
      const skus = (order.products ?? []).map(line => line.sku?.trim().toUpperCase());
      const repeatSameSku = skus.length > 0 && skus.every(sku => sku && seen.has(sku));
      for (const sku of skus) if (sku) seen.add(sku);
      previouslyBought.set(order.customerId, seen);
      if (order.orderDate < recentOrderDate) continue;
      for (const rule of activeRules) {
        const due = new Date(`${order.orderDate}T09:00:00+07:00`);
        due.setUTCDate(due.getUTCDate() + rule.offset);
        if (automation.activeFrom && due.toISOString() < automation.activeFrom) continue;
        if (customer.careResumedAt && due.toISOString() < customer.careResumedAt) continue;
        const id = `AUTO-${order.id}-${rule.offset}-${rule.purpose.slice(0, 8).replace(/\s/g, "")}`;
        if (customizedTasks.has(id)) continue;
        if (repeatSameSku && rule.offset === 7 && /khảo sát|hỏi thăm/i.test(rule.purpose)) {
          // The new policy applies to purchases from December 7 onward.
          const pauseReason = "Khách mua lại cùng SKU";
          if (order.orderDate < "2026-12-07") {
            orderOperations.push({ updateOne: { filter: { id, $or: [{ status: { $in: ["due", "overdue"] } }, { groupedInto: { $type: "string" } }] },
              update: { $set: { status: "paused", pauseReason }, $unset: { groupedInto: "", groupedPurposes: "" } } } });
            continue;
          }
          orderOperations.push({ updateOne: { filter: { id, status: "paused", pauseReason, source: "order-rule" },
            update: { $set: { status: "due" }, $unset: { pauseReason: "" } } } });
        }
        orderOperations.push({
          updateOne: {
            filter: { id },
            update: {
            $set: {
              customerId: order.customerId,
              customer: customer.name,
              phone: customer.phone,
              purpose: rule.purpose,
              owner: order.owner || customer.owner,
              dueAt: due.toISOString(),
              channel: rule.channel,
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
      if (customer.doNotContact || customer.carePausedReason) continue;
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
    const skuCareCreated = automation.orders ? await reconcileSkuCare(salesOrders, customerMap, now) : 0;
    await groupDailyOrderCare(db);
    created += birthdayCreated + holidayCreated + skuCareCreated;
    const overdueResult = await db
      .collection(collections.careTasks)
      .updateMany(
        { status: "due", dueAt: { $lt: now.toISOString() } },
        { $set: { status: "overdue", updatedAt: now.toISOString() } },
      );
    const reconciliation = await reconcileCustomers();
    const outcome = {
      source: "mongodb",
      created,
      birthdayCreated,
      holidayCreated,
      skuCareCreated,
      overdue: overdueResult.modifiedCount,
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
