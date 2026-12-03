import "server-only";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";

export async function customerTimeline(customerId: string, access: { orders: boolean; care: boolean; tickets: boolean; assignments: boolean }) {
  if (!hasDatabase()) return [];
  const db = await getDatabase();
  const recent = (name: string, date: string, projection: Record<string, number>) =>
    db.collection(name).find({ customerId }, { projection: { ...projection, [date]: 1 } })
      .sort({ [date]: -1, _id: -1 }).limit(20).toArray();
  const [orders, care, tickets, assignments] = await Promise.all([
    access.orders ? recent(collections.orders, "orderDate", { code: 1, "products.sku": 1 }) : [],
    access.care ? recent(collections.careActivities, "occurredAt", { channel: 1, result: 1, noPurchaseReason: 1 }) : [],
    access.tickets ? recent(collections.tickets, "createdAt", { id: 1, title: 1, status: 1 }) : [],
    access.assignments ? db.collection(collections.auditLogs).find({
      entity: "customer", entityId: customerId, action: "update",
      "before.owner": { $type: "string" }, "after.owner": { $type: "string" },
      $expr: { $ne: ["$before.owner", "$after.owner"] },
    }, { projection: { "before.owner": 1, "after.owner": 1, createdAt: 1 } }).sort({ createdAt: -1, _id: -1 }).limit(20).toArray() : [],
  ]);
  return [
    ...orders.map(row => ({ key: `order-${row._id}`, date: String(row.orderDate), title: `Đơn ${row.code}`,
      detail: (row.products ?? []).map((line: { sku?: string }) => line.sku).filter(Boolean).join(", ") })),
    ...care.map(row => ({ key: `care-${row._id}`, date: String(row.occurredAt), title: "Nhật ký chăm sóc",
      detail: [row.channel, row.result, row.noPurchaseReason].filter(Boolean).join(" · ") })),
    ...tickets.map(row => ({ key: `ticket-${row._id}`, date: String(row.createdAt), title: `Phiếu ${row.id}`,
      detail: [row.title, row.status].filter(Boolean).join(" · ") })),
    ...assignments.map(row => ({ key: `assignment-${row._id}`, date: String(row.createdAt), title: "Đổi người phụ trách",
      detail: `${row.before.owner} → ${row.after.owner}` })),
  ].filter(row => Number.isFinite(Date.parse(row.date))).sort((a, b) => Date.parse(b.date) - Date.parse(a.date) || b.key.localeCompare(a.key)).slice(0, 20);
}
