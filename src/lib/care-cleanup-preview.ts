import "server-only";
import { createHash } from "node:crypto";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";
import { stockReportsCollection } from "./customer-sku-preview";

type SpecialCareRow = { customerId: string; sku: string; reportedOn: string; name: string; owner: string };

export async function listSpecialCare(owner: string | undefined, page: number, size: number): Promise<{ rows: SpecialCareRow[]; total: number; page: number }> {
  if (!hasDatabase()) return { rows: [], total: 0, page: 1 };
  const [result] = await (await getDatabase()).collection(stockReportsCollection).aggregate<{ rows: SpecialCareRow[]; total: { count: number }[] }>([
    { $match: { mode: { $type: "string" } } },
    { $sort: { recordedAt: -1, _id: -1 } },
    { $group: { _id: { customerId: "$customerId", sku: "$sku" }, report: { $first: "$$ROOT" } } },
    { $match: { "report.mode": "issue" } },
    { $lookup: { from: collections.customers, localField: "_id.customerId", foreignField: "id", as: "customer" } },
    { $unwind: "$customer" },
    ...(owner !== undefined ? [{ $match: { "customer.owner": owner } }] : []),
    { $sort: { "report.recordedAt": -1, "report._id": -1 } },
    { $project: { _id: 0, customerId: "$_id.customerId", sku: "$_id.sku", reportedOn: "$report.reportedOn", name: "$customer.name", owner: "$customer.owner" } },
    { $facet: { rows: [{ $skip: (page - 1) * size }, { $limit: size }], total: [{ $count: "count" }] } },
  ]).toArray();
  const total = result?.total[0]?.count ?? 0, lastPage = Math.max(1, Math.ceil(total / size));
  return page > lastPage ? listSpecialCare(owner, lastPage, size) : { rows: result?.rows ?? [], total, page };
}

type ReactivationRow = { _id: string; archivedAt: string; name: string; owner: string; phone: string };

export async function listCareReactivation(page: number, size: number, now = new Date(), owner?: string): Promise<{ total: number; page: number; rows: ReactivationRow[] }> {
  if (!hasDatabase()) return { total: 0, page: 1, rows: [] };
  const db = await getDatabase();
  const recent = reportDay(new Date(now.getTime() - 180 * 86400000).toISOString());
  const [result] = await db.collection(collections.careTasks).aggregate<{
    total: { count: number }[];
    rows: ReactivationRow[];
  }>([
    { $match: { status: "paused", archivedAt: { $type: "string" }, cleanupRevision: { $exists: true }, customerId: { $type: "string" } } },
    { $project: { customerId: 1, archivedAt: 1 } },
    { $unionWith: { coll: collections.customers, pipeline: [
      { $match: { inactivityArchivedAt: { $type: "string" } } },
      { $project: { customerId: "$id", archivedAt: "$inactivityArchivedAt" } },
    ] } },
    { $group: { _id: "$customerId", archivedAt: { $max: "$archivedAt" } } },
    { $lookup: { from: collections.customers, localField: "_id", foreignField: "id", as: "customer" } },
    { $unwind: "$customer" },
    { $match: { ...(owner ? { "customer.owner": owner === "Chưa phân công" ? { $in: [null, "", owner] } : owner } : {}), "customer.doNotContact": { $ne: true }, "customer.carePausedReason": { $in: [null, ""] } } },
    { $lookup: { from: collections.orders, localField: "_id", foreignField: "customerId", as: "recentOrder", pipeline: [
      { $match: { orderDate: { $gte: recent }, status: "Mua hàng", deliveryState: { $nin: ["returned", "not_shipped"] } } }, { $limit: 1 },
    ] } },
    { $match: { "recentOrder.0": { $exists: false } } },
    { $project: { archivedAt: 1, name: "$customer.name", owner: "$customer.owner", phone: "$customer.phone" } },
    { $sort: { archivedAt: -1, _id: 1 } },
    { $facet: { total: [{ $count: "count" }], rows: [{ $skip: (page - 1) * size }, { $limit: size }] } },
  ]).toArray();
  const total = result?.total[0]?.count ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / size));
  return page > lastPage ? listCareReactivation(lastPage, size, now, owner) : { total, page, rows: result?.rows ?? [] };
}

export async function previewCareCleanup(filters: { owner?: string; segment?: string } = {}, now = new Date()) {
  if (!hasDatabase()) return null;
  const db = await getDatabase();
  const dayAgo = (days: number) => reportDay(new Date(now.getTime() - days * 86400000).toISOString());
  const today = dayAgo(0), old = dayAgo(30), recent = dayAgo(180);
  const [customers, tasks, recentCustomers] = await Promise.all([
    db.collection(collections.customers).find({}, { projection: { _id: 0, id: 1, name: 1, segment: 1 } }).toArray(),
    db.collection(collections.careTasks).find({ status: { $in: ["due", "overdue"] }, ...(filters.owner ? { owner: filters.owner } : {}) },
      { projection: { _id: 0, id: 1, customerId: 1, dueAt: 1, owner: 1, purpose: 1 } }).toArray(),
    db.collection(collections.orders).distinct("customerId", { status: "Mua hàng",
      orderDate: { $gte: recent, $lte: today }, deliveryState: { $nin: ["returned", "not_shipped"] } }),
  ]);
  const segments = new Map(customers.map(customer => [customer.id, customer.segment]));
  const names = new Map(customers.map(customer => [customer.id, customer.name]));
  const recentBuyers = new Set(recentCustomers);
  const counts = { keep: 0, archive: 0, reschedule: 0, review: 0 };
  const changes: { id: string; customerId: string; customer: string; day: string; dueAt: string; currentOwner?: string; owner: string; purpose: string; action: "archive" | "reschedule" | "review" }[] = [];
  for (const task of tasks) {
    const day = typeof task.dueAt === "string" ? reportDay(task.dueAt) : "";
    if (!day || day >= today || (filters.segment && segments.get(task.customerId) !== filters.segment)) continue;
    const action = !segments.has(task.customerId) ? "review" : day >= old ? "keep" :
      recentBuyers.has(task.customerId) ? "reschedule" : "archive";
    counts[action]++;
    if (action !== "keep") changes.push({
      id: task.id, customer: names.get(task.customerId) || task.customerId || "Chưa rõ",
      day, dueAt: task.dueAt, currentOwner: task.owner, customerId: task.customerId,
      owner: task.owner || "Chưa phân công", purpose: task.purpose || "", action,
    });
  }
  changes.sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id));
  const revision = createHash("sha256").update(JSON.stringify([today, filters.owner || "", filters.segment || "", counts, changes])).digest("hex");
  return { counts, changes, today, revision, segments: [...new Set(segments.values())].filter((value): value is string => typeof value === "string" && !!value).sort() };
}
