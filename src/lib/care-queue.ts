import type { Document } from "mongodb";
import { reportDay } from "./report-filters";

export const pendingCareStatuses = ["due", "overdue"];

export function rollingCareQueue(todayStart: string, includeHistory = false): Document[] {
  return [
    { $set: {
      queuePending: { $in: ["$status", pendingCareStatuses] },
      queuePast: { $lt: ["$dueAt", {
        $cond: [{ $eq: [{ $strLenCP: { $ifNull: ["$dueAt", ""] } }, 10] }, reportDay(todayStart), todayStart],
      }] },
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
