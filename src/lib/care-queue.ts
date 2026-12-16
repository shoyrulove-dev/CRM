import type { Document } from "mongodb";
import { reportDay } from "./report-filters";
import { occasionExpirationCutoff, occasionSources } from "./care-occasion";

export const pendingCareStatuses = ["due", "overdue"];

export function rollingCareQueue(todayStart: string, includeHistory = false, includePastTreatment = false): Document[] {
  const occasion = { $or: [{ $in: [{ $ifNull: ["$source", ""] }, occasionSources] }, { $ne: [{ $ifNull: ["$occasion", ""] }, ""] }] };
  const pastTreatment = { $and: ["$queuePast", { $not: [occasion] }] };
  return [
    { $set: {
      queuePending: { $in: ["$status", pendingCareStatuses] },
      queuePast: { $cond: [
        occasion,
        { $lte: ["$dueAt", occasionExpirationCutoff(Date.now())] },
        { $lt: ["$dueAt", {
        $cond: [{ $eq: [{ $strLenCP: { $ifNull: ["$dueAt", ""] } }, 10] }, reportDay(todayStart), todayStart],
        }] },
      ] },
    } },
    { $match: { $or: [{ queuePending: false }, { queuePast: false }, ...(includePastTreatment ? [{ $expr: pastTreatment }] : [])] } },
    { $sort: { queuePast: 1, followUpPriority: -1, dueAt: 1, id: 1 } },
    { $group: {
      _id: { $cond: [{ $and: ["$queuePending", { $not: ["$queuePast"] }, { $ne: [{ $ifNull: ["$customerId", ""] }, ""] }] },
        { customerId: "$customerId" }, { taskId: "$id" }] },
      first: { $first: "$$ROOT" },
      last: { $last: "$$ROOT" },
    } },
    { $replaceWith: { $cond: ["$first.queuePast", "$last", "$first"] } },
    ...(!includeHistory ? [{ $match: { queuePending: true } }] : []),
    { $unset: ["queuePending", "queuePast"] },
  ];
}
