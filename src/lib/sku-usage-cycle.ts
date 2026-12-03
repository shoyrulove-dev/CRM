import { validDay } from "./month-range";

const dayMs = 86_400_000;
const addDays = (day: string, count: number) =>
  new Date(Date.parse(day) + count * dayMs).toISOString().slice(0, 10);

type Purchase = {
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
  gift: boolean;
  components: { sku: string; quantity: number }[];
};

export const skuCycleCollection = "sku_usage_cycles";

export function previewSkuCare(input: { lastOrder: string; endsOn: string; firstPurchase: boolean; longTerm: boolean }) {
  const delivery = addDays(input.lastOrder, 3);
  const businessDay = (day: string) => new Date(day).getUTCDay() === 0 ? addDays(day, -1) : day;
  const steps = [
    ...(input.firstPurchase ? [{ step: "B1", day: addDays(delivery, 3), channel: "Zalo", purpose: "Hướng dẫn dùng, hỏi phản ứng ban đầu" }] : []),
    ...(input.longTerm ? [{ step: "B2", day: addDays(delivery, 14), channel: "Gọi điện", purpose: "Khảo sát hiệu quả" }] : []),
    { step: "B3", day: addDays(input.endsOn, -7), channel: "Zalo", purpose: "Nhắc tái mua" },
    { step: "B4", day: addDays(input.endsOn, 3), channel: "Gọi điện", purpose: "Hỏi lý do nếu chưa mua" },
    { step: "B5", day: addDays(input.endsOn, 30), channel: "Zalo", purpose: "Tái kích hoạt nếu vẫn chưa mua" },
  ];
  return steps.map(step => ({ ...step, day: businessDay(step.day) }));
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
