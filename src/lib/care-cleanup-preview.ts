import "server-only";
import { createHash } from "node:crypto";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";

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
