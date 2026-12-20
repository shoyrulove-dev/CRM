import { validDay } from "./month-range";

const dayMs = 86_400_000;
const addDays = (day: string, count: number) =>
  new Date(Date.parse(day) + count * dayMs).toISOString().slice(0, 10);

type Purchase = {
  orderId?: string;
  orderedOn: string;
  deliveredOn?: string;
  quantity: number;
  daysPerBox: number;
  excluded?: boolean;
};
type RemainingStock = { reportedOn: string; remainingDays: number };
export type SkuCycleConfig = {
  _id: string;
  packUnits: number | null;
  unitsPerDay: number | null;
  daysPerBox: number;
  category: string;
  followUpDays?: number;
  treatmentFollowUps?: number[] | null;
  treatmentEndDay?: number | null;
  gift: boolean;
  components: { sku: string; quantity: number }[];
};

export const skuCycleCollection = "sku_usage_cycles";

export const skuCareDefaults = [
  { step: "B1", offset: 3, channel: "Zalo", purpose: "Hướng dẫn dùng, hỏi phản ứng ban đầu" },
  { step: "B2", offset: 14, channel: "Gọi điện", purpose: "Khảo sát hiệu quả" },
  { step: "B3", offset: -7, channel: "Zalo", purpose: "Nhắc tái mua" },
  { step: "B4", offset: 3, channel: "Gọi điện", purpose: "Hỏi lý do nếu chưa mua" },
  { step: "B5", offset: 30, channel: "Zalo", purpose: "Tái kích hoạt nếu vẫn chưa mua" },
];
export const skuCareSettingsId = "sku_care_steps";

export function skuCareWorkday(day: string, holidays: Set<string>) {
  while (new Date(day).getUTCDay() === 0 || holidays.has(day)) day = addDays(day, -1);
  return day;
}

export function skuAfterDeliveryDay(orderedOn: string, deliveredOn: string | undefined, offset: number, holidays: Set<string>) {
  const delivery = validDay(deliveredOn ?? "") || addDays(orderedOn, 3);
  return skuCareWorkday(addDays(delivery, offset), holidays);
}

export function groupSkuReminderPreview(rows: { sku: string; endsOn: string; remindOn: string }[]) {
  const groups: { firstEnd: string; day: string; skus: string[] }[] = [];
  for (const row of [...rows].sort((a, b) => a.endsOn.localeCompare(b.endsOn) || a.sku.localeCompare(b.sku))) {
    const current = groups.at(-1);
    if (current && row.endsOn <= addDays(current.firstEnd, 7)) {
      current.skus.push(row.sku);
      if (row.remindOn < current.day) current.day = row.remindOn;
    } else {
      groups.push({ firstEnd: row.endsOn, day: row.remindOn, skus: [row.sku] });
    }
  }
  return groups;
}

export function previewSkuCare(input: { lastOrder: string; deliveredOn?: string; endsOn: string; longTerm: boolean; followUpDays?: number }, steps = skuCareDefaults, holidays: string[] = []) {
  const daysOff = new Set(holidays);
  return steps.filter(step => step.step !== "B2" || input.longTerm)
    .map(step => ({ ...step, day: step.step === "B1" || step.step === "B2"
      ? skuAfterDeliveryDay(input.lastOrder, input.deliveredOn, step.step === "B2" ? input.followUpDays ?? step.offset : step.offset, daysOff)
      : skuCareWorkday(addDays(input.endsOn, step.offset), daysOff) }));
}

/** Computes one customer's cycle for one SKU. Combo lines must already be expanded. */
export function skuUsageCycle(purchases: Purchase[], correction?: RemainingStock) {
  const events = purchases.flatMap(purchase => {
    if (purchase.excluded || !Number.isFinite(purchase.quantity) || purchase.quantity <= 0 ||
        !Number.isFinite(purchase.daysPerBox) || purchase.daysPerBox <= 0) return [];
    const ordered = validDay(purchase.orderedOn);
    const start = validDay(purchase.deliveredOn ?? "") || (ordered && addDays(ordered, 3));
    return start ? [{ day: start, duration: Math.ceil(purchase.quantity * purchase.daysPerBox), correction: false }] : [];
  });
  const reported = correction && validDay(correction.reportedOn);
  if (reported && Number.isSafeInteger(correction.remainingDays) && correction.remainingDays >= 0)
    events.push({ day: reported, duration: correction.remainingDays, correction: true });
  events.sort((a, b) => a.day.localeCompare(b.day) || Number(a.correction) - Number(b.correction));
  let endsOn = "";
  for (const event of events) {
    const start = event.correction || event.day > endsOn ? event.day : endsOn;
    endsOn = addDays(start, event.duration);
  }
  return endsOn ? { endsOn, remindOn: addDays(endsOn, -7) } : null;
}
