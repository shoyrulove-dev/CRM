import type { CareTask } from "./types";

export function careMilestoneLabel(task: Pick<CareTask, "id" | "orderId" | "source" | "skuCareStep">) {
  if (task.skuCareStep) return task.skuCareStep;
  if (task.source !== "order-rule" || !task.orderId) return "";
  const prefix = `AUTO-${task.orderId}-`;
  if (!task.id.startsWith(prefix)) return "";
  const offset = task.id.slice(prefix.length).match(/^(\d+)-/)?.[1];
  return offset ? `Lịch theo đơn cũ · Mốc ${offset} ngày` : "";
}
