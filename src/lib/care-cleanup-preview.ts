import "server-only";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";

export async function previewCareCleanup(filters: { owner?: string; segment?: string } = {}, now = new Date()) {
  if (!hasDatabase()) return null;
  const db = await getDatabase();
  const dayAgo = (days: number) => reportDay(new Date(now.getTime() - days * 86400000).toISOString());
  const today = dayAgo(0), old = dayAgo(30), recent = dayAgo(180);
  const [customers, tasks, recentCustomers] = await Promise.all([
    db.collection(collections.customers).find({}, { projection: { _id: 0, id: 1, segment: 1 } }).toArray(),
    db.collection(collections.careTasks).find({ status: { $in: ["due", "overdue"] }, ...(filters.owner ? { owner: filters.owner } : {}) },
      { projection: { _id: 0, customerId: 1, dueAt: 1 } }).toArray(),
    db.collection(collections.orders).distinct("customerId", { status: "Mua hàng",
      orderDate: { $gte: recent, $lte: today }, deliveryState: { $nin: ["returned", "not_shipped"] } }),
  ]);
  const segments = new Map(customers.map(customer => [customer.id, customer.segment]));
  const recentBuyers = new Set(recentCustomers);
  const counts = { keep: 0, archive: 0, reschedule: 0, review: 0 };
  for (const task of tasks) {
    const day = typeof task.dueAt === "string" ? reportDay(task.dueAt) : "";
    if (!day || day >= today || (filters.segment && segments.get(task.customerId) !== filters.segment)) continue;
    if (!segments.has(task.customerId)) counts.review++;
    else if (day >= old) counts.keep++;
    else if (recentBuyers.has(task.customerId)) counts.reschedule++;
    else counts.archive++;
  }
  return { counts, today, segments: [...new Set(segments.values())].filter((value): value is string => typeof value === "string" && !!value).sort() };
}
