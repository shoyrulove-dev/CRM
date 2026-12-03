export const healthTicketFields = [
  ["sku", "Mã SKU"], ["lot", "Số lô"], ["startedOn", "Ngày bắt đầu dùng"],
  ["dose", "Liều dùng"], ["symptoms", "Triệu chứng"], ["conditions", "Bệnh nền"], ["medications", "Thuốc đang dùng"],
] as const;

export type HealthTicket = Record<typeof healthTicketFields[number][0], string> & { medicalVisit: boolean };
