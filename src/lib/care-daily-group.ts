import type { Db, AnyBulkWriteOperation, Document } from "mongodb";
import { collections } from "./data-store";
import { reportDay } from "./report-filters";

export async function groupDailyOrderCare(db: Db, shopeeOrderIds: Set<string>, anonymousCustomerIds = new Set<string>()) {
  const tasks = db.collection(collections.careTasks);
  const rows = await tasks.find({
    source: { $in: ["order-rule", "sku-cycle", "holiday", "birthday"] }, customerId: { $type: "string", $ne: "" },
    deletedAt: { $exists: false },
    $or: [{ status: { $in: ["due", "overdue"] }, scheduleCustomized: { $ne: true } },
      { status: "paused", groupedInto: { $type: "string" }, scheduleCustomized: { $ne: true } }, { status: "done" }],
  }, { projection: { id: 1, customerId: 1, orderId: 1, dueAt: 1, status: 1, purpose: 1, skuCareStep: 1, groupedInto: 1, groupedPurposes: 1 } }).toArray();
  const grouped = new Map<string, typeof rows>();
  const parents = [...new Set(rows.map(row => row.groupedInto).filter(Boolean))];
  const deletedParents = new Set(parents.length ? await tasks.distinct("id", { id: { $in: parents }, deletedAt: { $exists: true } }) : []);
  for (const row of rows) {
    if (deletedParents.has(row.groupedInto)) continue;
    const day = reportDay(row.dueAt || "");
    if (!day) continue;
    const key = JSON.stringify([row.customerId, day, shopeeOrderIds.has(row.orderId),
      anonymousCustomerIds.has(row.customerId) ? row.orderId || row.id : ""]);
    const bucket = grouped.get(key) ?? [];
    bucket.push(row);
    grouped.set(key, bucket);
  }
  const writes: AnyBulkWriteOperation<Document>[] = [];
  const today = reportDay(new Date().toISOString());
  for (const bucket of grouped.values()) {
    const score = (row: typeof rows[number]) => row.status === "done" ? -1 : row.skuCareStep === "B3" ? 0 : row.skuCareStep ? 1 : row.orderId ? 2 : 3;
    bucket.sort((a, b) => score(a) - score(b) || a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id));
    const [main, ...extras] = bucket;
    const purposes = [...new Set(extras.map(row => row.purpose).filter(purpose => purpose && purpose !== main.purpose))];
    if (main.status !== "done" && (main.groupedInto || JSON.stringify(main.groupedPurposes ?? []) !== JSON.stringify(purposes))) {
      writes.push({ updateOne: { filter: { _id: main._id, status: main.status, scheduleCustomized: { $ne: true } }, update: {
        $set: { groupedPurposes: purposes, status: reportDay(main.dueAt) < today ? "overdue" : "due" }, $unset: { groupedInto: "" },
      } } });
    }
    for (const row of extras) {
      if (row.status === "done" || row.groupedInto === main.id) continue;
      writes.push({ updateOne: { filter: { _id: row._id, status: row.status, scheduleCustomized: { $ne: true } }, update: {
        $set: { status: "paused", groupedInto: main.id }, $unset: { groupedPurposes: "" },
      } } });
    }
  }
  for (let offset = 0; offset < writes.length; offset += 500) await tasks.bulkWrite(writes.slice(offset, offset + 500), { ordered: false });
}
