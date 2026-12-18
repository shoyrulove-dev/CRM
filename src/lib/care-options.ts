export const careOptionGroups = {
  purpose: "Nội dung chăm sóc",
  contactStatus: "Liên lạc",
  usageStatus: "Tình trạng dùng",
  customerFeedback: "Khách chia sẻ",
  result: "Kết quả",
  noPurchaseReason: "Lý do chưa mua",
} as const;

export type CareOptions = Partial<Record<keyof typeof careOptionGroups, string[]>>;

export const defaultCareOptions: CareOptions = {
  contactStatus: ["Gửi bài viết hữu ích - không cần hồi đáp"],
};
