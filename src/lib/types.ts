export type CareStatus = "due" | "overdue" | "done" | "missed";
export type UserRole = "super_admin" | "admin" | "sales" | "care";

export interface UserAccount {
  mustChangePassword?: boolean;
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  passwordHash: string;
  createdAt: string;
  updatedAt?: string;
  groupId?: string;
  canManageUsers?: boolean;
  sessionVersion?: number;
  lastLoginAt?: string;
  archivedAt?: string;
}
export type PermissionKey =
  "customers" | "care" | "tickets" | "reports" | "accounts" | "settings";
export interface PermissionGroup {
  id: string;
  name: string;
  permissions: PermissionKey[];
  createdAt: string;
  updatedAt?: string;
}

export interface Customer {
  rfmGroup?: string;
  doNotContact?: boolean;
  contactRefusalReason?: "zalo-only" | "all";
  contactPreferenceAt?: string;
  carePausedReason?: string;
  inactivityArchivedAt?: string;
  careCallSuppressed?: boolean;
  careResumedAt?: string;
  acquisitionSource?: import("./customer-acquisition").AcquisitionSource;
  haravanId?: string;
  haravanSource?: import("./haravan-customer-reconciliation").HaravanCustomerSource;
  haravanCorrections?: import("./haravan-customer-reconciliation").HaravanCustomerCorrections;
  contactPhone?: string;
  advisoryNote?: string;
  advisoryNoteBy?: string;
  advisoryNoteAt?: string;
  membershipTier?: string;
  loyaltyPoints?: number;
  loyaltySyncedAt?: string;
  loyaltyExpiresAt?: string | null;
  id: string;
  name: string;
  phone: string;
  owner: string;
  haravanEmployee?: string;
  haravanUserId?: string;
  segment: string;
  orders: number;
  revenue: number;
  lastOrder: string;
  nextCare: string;
  status: CareStatus;
  healthGoal: string;
  birthDate?: string;
  lastCare?: string;
}

export interface CareTask {
  title?: string;
  occasion?: string;
  completionNote?: string;
  id: string;
  customerId?: string;
  customer: string;
  phone: string;
  purpose: string;
  owner: string;
  dueAt: string;
  channel: string;
  status: CareStatus;
  orderId?: string;
  orderCode?: string;
  productSku?: string;
  productName?: string;
  recurrence?: "none" | "weekly" | "monthly" | "quarterly" | "yearly" | "custom";
  intervalDays?: number;
  recurrenceAnchorDay?: number;
  offsetDays?: number;
  completedAt?: string;
  source?: "manual" | "order-rule" | "birthday" | "holiday" | "sku-cycle";
  skuCareStep?: string;
  groupedPurposes?: string[];
  skuCareClosedByPurchase?: boolean;
  skuCareItems?: Array<{ sku: string; endsOn: string; orderId: string }>;
  scheduleCustomized?: boolean;
  scheduleLimit?: string;
}

export interface CareActivity {
  taskId?: string;
  id: string;
  customerId: string;
  occurredAt: string;
  channel: "Gọi điện" | "Facebook" | "Zalo" | "SMS" | "Trực tiếp";
  purpose: string;
  contactStatus: string;
  result: string;
  noPurchaseReason?: string;
  healthGoal?: string;
  satisfaction?: number;
  adverseReaction: boolean;
  note?: string;
  employee: string;
  orderId?: string;
  usageStatus?: string;
  customerFeedback?: string;
  linkedTicketId?: string;
  awaitingPurchaseOrder?: boolean;
  pinnedAt?: string;
  followUpAt?: string;
  careAttempt?: number;
  purchaseChannel?: string;
  productEndDate?: string;
  dueOffsetDays?: number;
  repurchaseTimely?: boolean;
}

export interface ServiceTicket {
  health?: import("./health-ticket").HealthTicket;
  id: string;
  customerId: string;
  customer: string;
  title: string;
  description: string;
  priority: "Thấp" | "Bình thường" | "Cao" | "Khẩn cấp";
  status: "Chờ duyệt" | "Chờ khách phản hồi" | "Mới" | "Đang xử lý" | "Chờ khách" | "Đã đóng";
  owner: string;
  createdAt: string;
  updatedAt?: string;
  closedAt?: string;
  orderCode?: string;
  returnProductSku?: string;
  returnProductName?: string;
  returnQuantity?: number;
  exchangeProductSku?: string;
  exchangeProductName?: string;
  exchangeQuantity?: number;
  approvedResolution?: string;
  resolution?:
    "Thu hàng - Hoàn tiền" | "Đổi hàng" | "Điều chỉnh cách dùng" | "Khác";
  updates?: Array<{
    id: string;
    content: string;
    author: string;
    createdAt: string;
  }>;
}

export interface LoginEvent {
  id: string;
  email: string;
  userId?: string;
  userName?: string;
  ip: string;
  success: boolean;
  reason?: string;
  createdAt: string;
}

export interface SalesOrder {
  shippingFee?: number | null;
  deliveryState?: "ready" | "in_transit" | "delivered" | "not_shipped" | "returned" | "unknown";
  haravanId?: string;
  reportAdjustment?: import("./order-report-adjustment").OrderReportAdjustment;
  id: string;
  code: string;
  customerId: string;
  orderDate: string;
  haravanCreatedAt?: string;
  deliveredOn?: string;
  shippingCarrier?: string;
  channel: string;
  location: string;
  customerSource: string;
  purchaseType: "Mua mới" | "Mua lại";
  status: "Mua hàng" | "Trả hàng" | "Hủy";
  products: Array<{
    haravanLineId?: string;
    sku: string;
    name: string;
    quantity: number;
    unitPrice: number;
    discount: number;
  }>;
  promotion?: string;
  haravanGiftPromotion?: { paidUnits?: 5 | 6; discount?: number } | null;
  giftSplits?: Record<string, { signature: string; giftUnits: number }>;
  gift?: string;
  total: number;
  paidByVisa?: number;
  owner: string;
  salesperson: string;
  returnQuantity?: number;
  returnRevenue?: number;
  returnReceivedAt?: string;
  loyaltyNote?: string;
}

export interface ProductOption {
  sku: string;
  name: string;
}
