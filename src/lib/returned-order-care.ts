import type { Db } from "mongodb";
import { collections } from "./data-store";

export async function pauseInvalidOrderCare(db: Db, orderIds?: string[]) {
  const invalid = await db.collection<{ id: string; code?: string }>(collections.orders).find({
    ...(orderIds ? { id: { $in: orderIds } } : {}),
    $or: [{ status: { $in: ["Hủy", "Trả hàng"] } }, { deliveryState: "returned" }],
  }, { projection: { id: 1, code: 1 } }).toArray();
  const tasks = db.collection(collections.careTasks);
  const now = new Date().toISOString();
  let count = 0;
  for (let offset = 0; offset < invalid.length; offset += 250) {
    const batch = invalid.slice(offset, offset + 250);
    const ids = batch.map(order => order.id).filter(Boolean);
    const codes = batch.flatMap(order => order.code ? [order.code] : []);
    const result = await tasks.updateMany({
      deletedAt: { $exists: false },
      $and: [{ $or: [{ status: { $in: ["due", "overdue", "missed"] } },
        { status: "paused", orderCareStoppedAt: { $exists: false } }] }],
      $or: [{ orderId: { $in: ids } }, { orderId: { $in: ["", null] }, orderCode: { $in: codes } }],
    }, {
      $set: { status: "paused", pauseReason: "Đơn đã hủy hoặc hoàn hàng", orderCareStoppedAt: now, updatedAt: now },
      $unset: { groupedInto: "", groupedPurposes: "" },
    });
    count += result.modifiedCount;
  }
  return count;
}
