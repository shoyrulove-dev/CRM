import type { SalesOrder } from "./types";

type Line = SalesOrder["products"][number];
export function giftSplitSignature(line: Line) {
  return JSON.stringify([line.sku, line.quantity, line.unitPrice, line.discount]);
}

export function suggestedGiftUnits(line: Line) {
  return line.sku?.trim().toUpperCase() === "HH007" && line.quantity === 6 &&
    line.unitPrice > 0 && line.unitPrice === line.discount ? 1 : null;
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
