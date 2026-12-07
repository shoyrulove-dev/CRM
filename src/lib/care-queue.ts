import type { Document } from "mongodb";

export const pendingCareStatuses = ["due", "overdue"];

export function rollingCareQueue(todayStart: string, includeHistory = false): Document[] {
  return [
    { $set: {
      queuePending: { $in: ["$status", pendingCareStatuses] },
      queuePast: { $lt: ["$dueAt", todayStart] },
    } },
    { $sort: { queuePast: 1, dueAt: 1, id: 1 } },
    { $group: {
      _id: { $cond: [{ $and: ["$queuePending", { $ne: [{ $ifNull: ["$customerId", ""] }, ""] }] },
        { customerId: "$customerId" }, { taskId: "$id" }] },
      first: { $first: "$$ROOT" },
      last: { $last: "$$ROOT" },
    } },
    { $replaceWith: { $cond: ["$first.queuePast", "$last", "$first"] } },
    ...(!includeHistory ? [{ $match: { queuePending: true } }] : []),
    { $unset: ["queuePending", "queuePast"] },
  ];
}
