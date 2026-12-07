import "server-only";
import { getDatabase, hasDatabase } from "./mongodb";
import { collections } from "./data-store";

type HealthTask = { customerId?: string; purpose?: string; productSku?: string; skuCareStep?: string; skuCareItems?: { sku: string }[] };

export function repurchaseSku(task: HealthTask) {
  return task.skuCareStep === "B3" || task.purpose?.toLocaleLowerCase("vi").includes("nhắc tái mua")
    ? task.productSku?.trim().toUpperCase() || "" : "";
}

export async function openHealthHolds(customerIds: string[]) {
  if (!customerIds.length || !hasDatabase()) return new Set<string>();
  const rows = await (await getDatabase()).collection(collections.tickets).find({
    customerId: { $in: customerIds }, status: { $ne: "Đã đóng" }, "health.sku": { $type: "string" },
  }, { projection: { customerId: 1, "health.sku": 1 } }).toArray();
  return new Set(rows.map(row => JSON.stringify([row.customerId, row.health.sku.trim().toUpperCase()])));
}

export function isHealthHeld(task: HealthTask, holds: Set<string>) {
  const skus = task.skuCareStep === "B3" && task.skuCareItems?.length ? task.skuCareItems.map(item => item.sku) : [repurchaseSku(task)];
  return skus.some(sku => sku && holds.has(JSON.stringify([task.customerId, sku])));
}

export const healthHoldMessage = "Lịch nhắc tái mua đang tạm dừng vì còn phiếu sức khỏe mở cho sản phẩm này.";
