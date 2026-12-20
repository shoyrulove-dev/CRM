import type { SalesOrder } from "./types";

export const treatmentPlanStart = "2026-12-07";
export function usesTreatmentPlan(order: Pick<SalesOrder, "orderDate" | "code">) {
  return order.orderDate >= treatmentPlanStart || order.code?.replace(/^#/, "") === "16152.26";
}

export function skuTreatmentStart(sku: string, orderDay: string, defaultStart: string) {
  return sku === "HH026" ? orderDay : defaultStart;
}
const dayMs = 86400000;
const shift = (day: string, days: number) => new Date(Date.parse(day) + days * dayMs).toISOString().slice(0, 10);
export const treatmentScheduleLimit = (endsOn: string) => shift(endsOn, 180);
const followUps = [
  [7, "HH003 HH007 HH024 HH013 HH021 HH027 HH032", "Hỏi thăm tình trạng sử dụng và phản ứng ban đầu"],
  [14, "HH004 HH008 HH009 HH010 HH011 HH012 HH014 HH015 HH016 HH017 HH018 HH019 HH022_ACT6 HH023_ACT6 HH025_ACT2 HH026 HH031 HH033", "Hỏi thăm tiến độ và gửi lưu ý sử dụng"],
  [28, "HH002 HH013 HH021 HH022_ACT6 HH025_ACT2 HH027", "Hỏi cảm nhận sau một tháng"],
  [42, "HH014 HH016", "Gửi lưu ý sử dụng và tư vấn sản phẩm phù hợp"],
  [80, "HH014", "Duy trì tương tác trong liệu trình dài"],
] as const;
const oneBoxReminder = new Map<number, string[]>([
  [14, ["HH007"]], [28, ["HH003", "HH010", "HH017", "HH026", "HH032"]],
  [42, ["HH012", "HH015", "HH018", "HH019", "HH022_ACT6", "HH023_ACT6", "HH025_ACT2", "HH031", "HH033"]],
  [55, ["HH009", "HH011", "HH013", "HH021", "HH027"]], [80, ["HH004", "HH008", "HH016"]], [120, ["HH014"]],
]);

export function treatmentStart(order: Pick<SalesOrder, "channel" | "orderDate" | "shippingCarrier">) {
  const carrier = (order.shippingCarrier || "").trim().toLowerCase();
  const immediate = order.channel?.trim().toLowerCase() === "pos" || /ahamove/.test(carrier) || /^(khác|other)$/.test(carrier);
  return immediate ? order.orderDate : shift(order.orderDate, 3);
}

export function recentSkuRepurchase(purchases: { orderId?: string; orderedOn: string }[], orderId: string, day: string) {
  const current = Date.parse(day);
  return purchases.some(purchase => {
    const gap = current - Date.parse(purchase.orderedOn);
    return purchase.orderId !== orderId && gap >= 0 && gap <= 30 * dayMs;
  });
}

export function treatmentPlan(sku: string, start: string, endsOn: string, quantity: number, repeat: boolean, corrected: boolean, config?: { treatmentFollowUps?: number[] | null; treatmentEndDay?: number | null }) {
  const duration = Math.round((Date.parse(endsOn) - Date.parse(start)) / dayMs);
  const reminders = [...oneBoxReminder].find(([, codes]) => codes.includes(sku));
  const configuredEnd = config?.treatmentEndDay ?? reminders?.[0];
  const endOffset = !corrected && configuredEnd ? configuredEnd * Math.max(1, quantity) : duration;
  const beforeEnd = shift(start, Math.max(0, endOffset));
  const rows = new Map<number, string>();
  for (const [offset, codes, purpose] of followUps) {
    if (!config?.treatmentFollowUps && codes.split(" ").includes(sku) && !(repeat && (offset === 7 || offset === 14))) rows.set(offset, purpose);
  }
  for (const offset of config?.treatmentFollowUps ?? []) {
    if (!repeat || (offset !== 7 && offset !== 14)) rows.set(offset, followUps.find(([day]) => day === offset)?.[2] ?? "Hỏi thăm trong liệu trình");
  }
  if (!config?.treatmentFollowUps && !repeat && !rows.size) rows.set(7, "Hỏi thăm tình trạng sử dụng và phản ứng ban đầu");
  if (endOffset >= 60) for (let offset = 30; offset < endOffset && offset <= 3650; offset += 30) {
    if (!rows.has(offset)) rows.set(offset, "Hỏi thăm giữa liệu trình");
  }
  return [...[...rows].filter(([offset]) => shift(start, offset) < beforeEnd).map(([offset, purpose]) => ({
    step: `LT-${offset}`, day: shift(start, offset), title: "Đang dùng tiếp", purpose, channel: "Gọi điện",
  })), { step: "B3", day: beforeEnd, title: "Hết liệu trình", purpose: "Nhắc tái mua", channel: "Zalo" }];
}

export const treatmentAlertThresholds = [30, 60, 90, 120, 180] as const;

export function rescheduleTreatment(plan: ReturnType<typeof treatmentPlan>, reportedOn: string, endsOn: string) {
  const previousEnd = plan.at(-1)!.day;
  const change = Math.round((Date.parse(endsOn) - Date.parse(previousEnd)) / dayMs);
  return plan.flatMap(step => {
    if (step.step === "B3") return [{ ...step, day: endsOn }];
    if (step.day < reportedOn) return [];
    const day = shift(step.day, change);
    return day >= reportedOn && day < endsOn ? [{ ...step, day }] : [];
  });
}

export function treatmentAlert(endsOn: string, today: string) {
  const elapsed = Math.floor((Date.parse(today) - Date.parse(endsOn)) / dayMs);
  return [...treatmentAlertThresholds].reverse().find(days => elapsed >= days);
}
