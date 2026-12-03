import "server-only";
import { getDatabase, hasDatabase } from "./mongodb";

export const salesChannelGroups = ["Online", "Offline", "Sàn TMĐT"] as const;
export type SalesChannel = { code: string; label: string; group: typeof salesChannelGroups[number] };
export const salesChannelCollection = "sales_channel_map";
export const salesChannelKey = (code: string) => code.trim().toLowerCase();
const defaults: SalesChannel[] = [
  { code: "web", label: "Website", group: "Online" },
  { code: "pos", label: "Cửa hàng (POS)", group: "Offline" },
  { code: "harasocial", label: "Haravan Social", group: "Online" },
  { code: "zalo", label: "Zalo", group: "Online" },
  { code: "facebook", label: "Facebook", group: "Online" },
  { code: "shopee", label: "Shopee", group: "Sàn TMĐT" },
  { code: "google shop", label: "Google Shop", group: "Sàn TMĐT" },
  { code: "tiktok", label: "TikTok Shop", group: "Sàn TMĐT" },
  { code: "tiktok shop", label: "TikTok Shop", group: "Sàn TMĐT" },
  { code: "lazada", label: "Lazada", group: "Sàn TMĐT" },
];

export async function loadSalesChannels() {
  const result = new Map(defaults.map(row => [row.code, row]));
  if (hasDatabase()) {
    const rows = await (await getDatabase()).collection<SalesChannel>(salesChannelCollection).find().toArray();
    for (const row of rows) result.set(row.code, row);
  }
  return result;
}

export function salesChannelLabel(map: Map<string, SalesChannel>, code: string) {
  return map.get(salesChannelKey(code))?.label ?? (code ? `Chưa phân loại (mã: ${code})` : "Chưa rõ kênh");
}
