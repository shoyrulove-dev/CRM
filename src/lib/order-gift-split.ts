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
  const line = order.products[index], split = order.giftSplits?.[String(index)];
  return line && split?.signature === giftSplitSignature(line) ? split.giftUnits : null;
}
