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
