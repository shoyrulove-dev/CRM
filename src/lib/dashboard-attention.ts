import "server-only";
import { collections } from "./data-store";
import { isCareOccasion } from "./care-occasion";
import { getDatabase, hasDatabase } from "./mongodb";
import { customerDateRange, dayBounds } from "./month-range";
import { reportDay } from "./report-filters";
import { canSeeAll, hasPermission, type SessionUser } from "./session";
import type { CareTask, Customer, SalesOrder } from "./types";

export const attentionKinds = ["overdue", "due", "archived"] as const;
export type AttentionKind = typeof attentionKinds[number];
export const attentionLabels = {
  overdue: "Kh\u00e1ch qu\u00e1 h\u1ea1n",
  due: "Kh\u00e1ch \u0111\u1ebfn h\u1ea1n",
  archived: "L\u01b0u tr\u1eef kh\u00e1ch qu\u00e1 h\u1ea1n 180 ng\u00e0y kh\u00f4ng c\u00f3 \u0111\u01a1n",
};
const dayMs = 86400000;

export async function getDashboardAttention(user: SessionUser, filters: { from?: string; to?: string; owner?: string; channel?: string }) {
  const result = {
    tickets: { closed: 0, total: 0 },
    overdue: [] as CareTask[],
    due: [] as CareTask[],
    archived: [] as Customer[],
  };
  const range = customerDateRange(filters.from, filters.to);
  const from = range.from, to = range.to;
  if (!from || !to || range.invalid || range.future || user.mustChangePassword || !hasDatabase()) return result;
  const db = await getDatabase();
  const owner = canSeeAll(user) ? filters.owner : user.name;
  const ownerScope = owner ? { owner } : {};
  const bounds = { $gte: dayBounds(from)!.$gte, $lte: dayBounds(to)!.$lte };
  const today = reportDay(new Date().toISOString());
  const cutoff = reportDay(new Date(Date.parse(to) - 180 * dayMs).toISOString());
  const orderStart = from < cutoff ? from : cutoff;
  const canCare = hasPermission(user, "care");
  const taskCollection = db.collection<CareTask>(collections.careTasks);
  const [ticketStats, tasks, archiveChannelIds] = await Promise.all([
    hasPermission(user, "tickets") ? db.collection(collections.tickets).aggregate<{ total: number; closed: number }>([
      { $match: { ...ownerScope, createdAt: bounds } },
      { $group: { _id: null, total: { $sum: 1 }, closed: { $sum: { $cond: [{ $eq: ["$status", "\u0110\u00e3 \u0111\u00f3ng"] }, 1, 0] } } } },
    ]).next() : null,
    canCare ? taskCollection.find({
      ...ownerScope, ...(filters.channel ? { channel: filters.channel } : {}),
      status: { $in: ["due", "overdue"] }, deletedAt: { $exists: false },
      customerId: { $type: "string", $ne: "" },
      $or: [{ dueAt: { ...bounds, $regex: /T/ } }, { dueAt: { $gte: from, $lte: to, $regex: /^\d{4}-\d{2}-\d{2}$/ } }],
    }, { projection: { _id: 0, id: 1, customerId: 1, customer: 1, phone: 1, owner: 1, dueAt: 1, source: 1, occasion: 1, orderId: 1, orderCode: 1, status: 1, purpose: 1, channel: 1, productSku: 1, skuCareStep: 1, skuCareItems: 1 } })
      .sort({ dueAt: 1, id: 1 }).toArray() : [],
    canCare && filters.channel ? db.collection(collections.careTasks).distinct<string>("customerId", {
      channel: filters.channel, status: "paused", pauseReason: "Qu\u00e1 180 ng\u00e0y ch\u01b0a mua l\u1ea1i", deletedAt: { $exists: false },
    }) : null,
  ]);
  if (ticketStats) result.tickets = { closed: ticketStats.closed, total: ticketStats.total };
  if (!canCare) return result;

  const customerIds = [...new Set(tasks.flatMap(task => task.customerId ? [task.customerId] : []))];
  const customerCollection = db.collection<Customer>(collections.customers);
  const [orders, archived] = await Promise.all([
    customerIds.length ? db.collection<SalesOrder>(collections.orders).find({
      customerId: { $in: customerIds }, status: "Mua h\u00e0ng", deliveryState: { $nin: ["returned", "not_shipped"] },
      $or: [
        { orderDate: { $gte: orderStart, $lte: to, $regex: /^\d{4}-\d{2}-\d{2}$/ } },
        { orderDate: { $gte: dayBounds(orderStart)!.$gte, $lte: bounds.$lte, $regex: /T/ } },
      ],
    }, { projection: { _id: 0, customerId: 1, orderDate: 1 } }).toArray() : [],
    customerCollection.find({
      ...ownerScope, inactivityArchivedAt: { $type: "string", $lte: bounds.$lte },
      ...(archiveChannelIds ? { id: { $in: archiveChannelIds } } : {}),
    }, { projection: { _id: 0, id: 1, name: 1, owner: 1, inactivityArchivedAt: 1 } })
      .sort({ inactivityArchivedAt: -1, id: 1 }).toArray(),
  ]);
  result.archived = archived;
  const recentBuyers = new Set<string>(), periodBuyers = new Set<string>();
  for (const order of orders) {
    const day = reportDay(order.orderDate);
    if (!day || day > to) continue;
    if (day > cutoff) recentBuyers.add(order.customerId);
    if (day >= from) periodBuyers.add(order.customerId);
  }
  const due = new Map<string, CareTask>(), overdue = new Map<string, CareTask>();
  for (const task of tasks) {
    const id = task.customerId;
    if (!id || periodBuyers.has(id)) continue;
    const day = reportDay(task.dueAt);
    if (!day || isCareOccasion(task)) continue;
    if (task.orderId || task.orderCode) due.set(id, task);
    if (day < today && day >= from && recentBuyers.has(id)) overdue.set(id, task);
  }
  result.due = [...due.values()];
  result.overdue = [...overdue.values()];
  return result;
}
