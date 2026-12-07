import type { SalesOrder } from "./types";

type Line = SalesOrder["products"][number];
const standaloneGiftSkus = new Set(["HT002", "HT003", "HT004", "HH028"]);
const skuKey = (line: Line) => line.sku?.trim().toUpperCase();

export function readHaravanGiftPromotion(note?: string | null, codes?: Array<{ code?: string; amount?: number | string; type?: string }> | null) {
  const entries = Array.isArray(codes) ? codes : [];
  const variants = new Set([note ?? "", ...entries.filter((item) => item?.type !== "shipping").map((item) => item?.code ?? "")]
    .flatMap((value) => [...value.matchAll(/\bCTKM2026\s*\(\s*([56])\s*\+\s*1\s*\)/gi)].map((match) => Number(match[1]))));
  if (variants.size > 1) return null;
  if (variants.has(5)) return { paidUnits: 5 as const };
  if (variants.has(6)) return { paidUnits: 6 as const };

  const legacy = entries.filter((item) => item?.type !== "shipping" && item?.code?.trim().toUpperCase() === "CTKM2026");
  if (legacy.length !== 1) return null;
  const discount = Number(legacy[0].amount);
  return discount > 0 ? { discount } : null;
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
    const primary = paid.find(item => skuKey(item) === "HH007" && item.quantity === 3);
    const gift = paid.find(item => skuKey(item) === "HH024" && item.quantity === 2 && item.unitPrice === promotion.discount);
    if (primary && gift) {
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
