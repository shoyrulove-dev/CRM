import type { SalesOrder } from "./types";

type Line = SalesOrder["products"][number];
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
