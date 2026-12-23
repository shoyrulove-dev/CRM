import type { SalesOrder } from "./types";

export function usesTreatmentPlan(order: Pick<SalesOrder, "orderDate">) {
  return Boolean(order.orderDate);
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
export function treatmentStart(order: Pick<SalesOrder, "channel" | "orderDate" | "shippingCarrier">) {
  const carrier = (order.shippingCarrier || "").trim().toLowerCase();
  const immediate = order.channel?.trim().toLowerCase() === "pos" || /ahamove/.test(carrier) || /^(khác|other)$/.test(carrier);
  return immediate ? order.orderDate : shift(order.orderDate, 3);
}

export function hasPriorSkuPurchase(purchases: { orderId?: string; orderedOn: string }[], orderId: string, day: string) {
  const currentIndex = purchases.findIndex(purchase => purchase.orderId === orderId);
  return purchases.some((purchase, index) => purchase.orderId !== orderId &&
    (purchase.orderedOn < day || (purchase.orderedOn === day && currentIndex >= 0 && index < currentIndex)));
}

export function treatmentPlan(sku: string, start: string, endsOn: string, repeat: boolean, config?: { treatmentFollowUps?: number[] | null }) {
  const duration = Math.round((Date.parse(endsOn) - Date.parse(start)) / dayMs);
  const reminderOffset = Math.max(0, duration - 7);
  const rows = new Map<number, string>();
  if (!repeat) {
    const initialOffsets = config?.treatmentFollowUps ??
      followUps.filter(([, codes]) => codes.split(" ").includes(sku)).map(([offset]) => offset);
    for (const offset of initialOffsets.filter(offset => offset <= 14))
      rows.set(offset, followUps.find(([day]) => day === offset)?.[2] ?? "Hỏi thăm trong liệu trình");
  }
  for (let offset = 30; offset < duration && offset <= 3650; offset += 30)
    rows.set(offset, "Chăm sóc định kỳ");
  return [...rows].filter(([offset]) => offset < reminderOffset).sort(([left], [right]) => left - right)
    .map(([offset, purpose]) => ({
      step: `LT-${offset}`, day: shift(start, offset), title: "Đang dùng tiếp", purpose, channel: "Gọi điện",
    })).concat({ step: "B3", day: shift(start, reminderOffset), title: "Sắp hết liệu trình", purpose: "Nhắc tái mua", channel: "Zalo" });
}

export const treatmentAlertThresholds = [30, 60, 90, 120, 180] as const;

export function rescheduleTreatment(plan: ReturnType<typeof treatmentPlan>, reportedOn: string, endsOn: string) {
  const previousEnd = plan.at(-1)!.day;
  const nextReminder = shift(endsOn, -7);
  const change = Math.round((Date.parse(nextReminder) - Date.parse(previousEnd)) / dayMs);
  return plan.flatMap(step => {
    if (step.step === "B3") return [{ ...step, day: nextReminder < reportedOn ? reportedOn : nextReminder }];
    if (step.day < reportedOn) return [];
    const day = shift(step.day, change);
    return day >= reportedOn && day < endsOn ? [{ ...step, day }] : [];
  });
}

export function treatmentAlert(endsOn: string, today: string) {
  const elapsed = Math.floor((Date.parse(today) - Date.parse(endsOn)) / dayMs);
  return [...treatmentAlertThresholds].reverse().find(days => elapsed >= days);
}
