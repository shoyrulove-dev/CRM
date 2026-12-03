import "server-only";
import { getDatabase, hasDatabase } from "./mongodb";
import { collections } from "./data-store";

export function repurchaseSku(task: { purpose?: string; productSku?: string }) {
  return task.purpose?.toLocaleLowerCase("vi").includes("nhắc tái mua") ? task.productSku?.trim().toUpperCase() || "" : "";
}

export async function openHealthHolds(customerIds: string[]) {
  if (!customerIds.length || !hasDatabase()) return new Set<string>();
  const rows = await (await getDatabase()).collection(collections.tickets).find({
    customerId: { $in: customerIds }, status: { $ne: "Đã đóng" }, "health.sku": { $type: "string" },
  }, { projection: { customerId: 1, "health.sku": 1 } }).toArray();
  return new Set(rows.map(row => JSON.stringify([row.customerId, row.health.sku])));
}

export function isHealthHeld(task: { customerId?: string; purpose?: string; productSku?: string }, holds: Set<string>) {
  const sku = repurchaseSku(task);
  return !!sku && holds.has(JSON.stringify([task.customerId, sku]));
}

export const healthHoldMessage = "Lịch nhắc tái mua đang tạm dừng vì còn phiếu sức khỏe mở cho sản phẩm này.";
