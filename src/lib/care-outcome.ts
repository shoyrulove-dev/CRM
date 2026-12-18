export const noPurchaseReasons = [
  "Chưa dùng hết", "Giá cao", "Chưa thấy hiệu quả", "Sợ lừa đảo",
  "Mua qua đại lý / nơi khác", "Người dùng tạm ngưng", "Phản ứng không mong muốn", "Khác",
] as const;

export function validateCareOutcome(result: unknown, reason: unknown, note: unknown, allowed: readonly string[] = noPurchaseReasons) {
  const reasons = typeof reason === "string" ? reason.split("; ").filter(Boolean) : [];
  if (reasons.some(value => !allowed.includes(value)))
    return "Chọn lý do trong danh sách.";
  if (result === "Chưa mua" && !reasons.length)
    return "Chọn lý do khách chưa mua.";
  if (reasons.includes("Khác") && (typeof note !== "string" || !note.trim()))
    return "Ghi rõ lý do khi chọn Khác.";
  return "";
}
