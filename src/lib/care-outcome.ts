export const noPurchaseReasons = [
  "Chưa dùng hết", "Giá cao", "Chưa thấy hiệu quả", "Sợ lừa đảo",
  "Mua qua đại lý / nơi khác", "Người dùng tạm ngưng", "Phản ứng không mong muốn", "Khác",
] as const;

export function validateCareOutcome(result: unknown, reason: unknown, note: unknown) {
  if (result === "Chưa mua" && !noPurchaseReasons.some(item => item === reason))
    return "Chọn lý do khách chưa mua.";
  if (reason === "Khác" && (typeof note !== "string" || !note.trim()))
    return "Ghi rõ lý do khi chọn Khác.";
  return "";
}
