import type { CareTask } from "./types";

export const careOccasions = ["Sinh nhật", "Giáng sinh", "Năm mới", "8/3", "30/4", "1/5", "2/9", "20/10", "Tết", "Ngày lễ khác"] as const;
export const occasionSources = ["birthday", "holiday"] as const;
export const occasionExpirationCutoff = (now: number) => new Date(now - 86400000).toISOString();
export const isOccasionExpired = (dueAt: string, now: number) => Date.parse(dueAt) <= Date.parse(occasionExpirationCutoff(now));
export const isCareOccasion = (task: Pick<CareTask, "source" | "occasion">) =>
  Boolean(task.occasion || occasionSources.some(source => source === task.source));

export function careOccasionName(task: Pick<CareTask, "source" | "occasion" | "purpose">) {
  if (task.occasion) return task.occasion;
  if (task.source === "birthday") return "Sinh nhật";
  return careOccasions.find(occasion => task.purpose?.toLowerCase().includes(occasion.toLowerCase())) ??
    (task.purpose?.includes("Quốc tế Phụ nữ") ? "8/3" : task.purpose?.includes("Quốc tế Lao động") ? "1/5" :
      task.purpose?.includes("Quốc khánh") ? "2/9" : task.purpose?.includes("Phụ nữ Việt Nam") ? "20/10" : "Ngày lễ khác");
}
