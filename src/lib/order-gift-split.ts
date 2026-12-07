import type { SalesOrder } from "./types";

type Line = SalesOrder["products"][number];
const standaloneGiftSkus = new Set(["HT002", "HT003", "HT004", "HH028"]);
const skuKey = (line: Line) => line.sku?.trim().toUpperCase();

export function readHaravanGiftPromotion(note?: string | null, codes?: Array<{ code?: string; amount?: number | string; type?: string }> | null) {
  const entries = Array.isArray(codes) ? codes : [];
  const marker = /\bCTKM2026\s*(?:\(\s*([56])\s*\+\s*1\s*\)|:\s*MUA\s+([56])\s+TẶNG\s+1\b)/gi;
  const variants = new Set([note ?? "", ...entries.filter((item) => item?.type !== "shipping").map((item) => item?.code ?? "")]
    .flatMap((value) => [...value.matchAll(marker)].map((match) => Number(match[1] ?? match[2]))));
  if (variants.size > 1) return null;
  const legacy = entries.filter((item) => item?.type !== "shipping" && item?.code &&
    (item.code.trim().toUpperCase() === "CTKM2026" || [...item.code.matchAll(marker)].length > 0));
  const amount = legacy.length === 1 ? Number(legacy[0].amount) : 0;
  const discount = Number.isFinite(amount) && amount > 0 ? amount : undefined;
  if (variants.has(5)) return { paidUnits: 5 as const, ...(discount ? { discount } : {}) };
  if (variants.has(6)) return { paidUnits: 6 as const, ...(discount ? { discount } : {}) };
  if (legacy.length !== 1) return null;
  return discount ? { discount } : null;
}

export function automaticGiftUnits(order: SalesOrder, index: number) {
  const promotion = order.haravanGiftPromotion;
  const line = order.products[index];
  if (!promotion || !line || savedGiftSplit(order, index)) return null;
  const paid = order.products.filter(item => item.unitPrice > 0);
  const standaloneGift = (item: Line) => item.unitPrice === 0 && standaloneGiftSkus.has(skuKey(item));
  const candidates = paid.filter(item => skuKey(item) && (promotion.paidUnits
    ? item.quantity === promotion.paidUnits + 1
    : paid.length === 1 && order.products.every(other => other === item || standaloneGift(other)) &&
      [6, 7].includes(item.quantity) && item.unitPrice === promotion.discount));
  if (candidates.length === 1) {
    if (candidates[0] === line) return 1;
    if (standaloneGift(line)) return line.quantity;
  }
  if (!promotion.paidUnits && paid.length === 2 && order.products.every(item => item.unitPrice > 0 || standaloneGift(item))) {
    const primary = paid.find(item => ["HH007", "HH010"].includes(skuKey(item)) && item.quantity === 3);
    if (!primary) return null;
    const gift = paid.find(item => item.unitPrice === promotion.discount && (
      (skuKey(primary) === "HH007" && skuKey(item) === "HH024" && [1, 2].includes(item.quantity)) ||
      (skuKey(primary) === "HH010" && skuKey(item) === "HH023_ACT6" && item.quantity === 1)));
    if (gift) {
      if (line === gift) return 1;
      if (line === primary) return 0;
      if (standaloneGift(line)) return line.quantity;
    }
  }
  return null;
}

// The report passes an order total that already excludes shipping.
export function giftReportLineDiscount(order: SalesOrder, index: number, automatic: number | null) {
  const line = order.products[index];
  const recorded = line.discount ?? 0;
  const discount = order.haravanGiftPromotion?.discount;
  if (automatic !== 1 || !discount || line.unitPrice !== discount || recorded) return recorded;
  const lineSum = order.products.reduce((total, item) => total + item.quantity * item.unitPrice - (item.discount ?? 0), 0);
  return lineSum - order.total === discount ? discount : recorded;
}
export function giftSplitSignature(line: Line) {
  return JSON.stringify([line.sku, line.quantity, line.unitPrice, line.discount]);
}

export function suggestedGiftUnits(line: Line) {
  const sku = line.sku?.trim().toUpperCase();
  return (sku === "HH007" || sku === "HH010") && line.quantity === 6 &&
    line.unitPrice > 0 && line.unitPrice === line.discount ? 1 : null;
}

export function giftSplitGuidance(order: SalesOrder, index: number) {
  const line = order.products[index];
  const sku = line.sku?.trim().toUpperCase();
  if (sku === "HH010" && suggestedGiftUnits(line) === 1) {
    return "CTKM HH010: mua 5, tặng 1 HH010. Nếu khách đã mua Sụn cá mập trước 01/12/2026, kiểm tra thêm 3 hộp HH003 tặng trên đơn.";
  }
  if (sku === "HH003" && order.products.some((product) => product.sku?.trim().toUpperCase() === "HH010" && suggestedGiftUnits(product) === 1)) {
    return "Chỉ xác nhận 3 hộp HH003 là quà khi đơn thực tế có tặng và lịch sử khách có mua Sụn cá mập trước 01/12/2026.";
  }
}

export function confirmedGiftUnits(order: SalesOrder, index: number) {
  const line = order.products[index];
  const split = savedGiftSplit(order, index);
  return line && split?.signature === giftSplitSignature(line) ? split.giftUnits : null;
}

export function giftSplitKey(line: Line, index: number) {
  return line.haravanLineId ? `haravan_${line.haravanLineId}` : String(index);
}

export function savedGiftSplit(order: SalesOrder, index: number) {
  const line = order.products[index];
  if (!line || !order.giftSplits) return undefined;
  const split = order.giftSplits[giftSplitKey(line, index)];
  if (split || !line.haravanLineId) return split;

  const legacy = order.giftSplits[String(index)];
  if (!legacy) return undefined;
  const matchingLines = order.products.filter((product) => giftSplitSignature(product) === legacy.signature);
  return matchingLines.length > 1 ? undefined : legacy;
}
