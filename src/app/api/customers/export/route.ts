import { NextRequest } from "next/server";
import { customerCareStates, customersWhoBoughtSku, listCustomers, purchaseCountFilter } from "@/lib/data-store";
import { getCurrentUser } from "@/lib/current-user";
import { createExcelFile, excelResponse, vietnamDateStamp } from "@/lib/excel";
import { hasPermission } from "@/lib/session";
import { customerDateRange } from "@/lib/month-range";
import { customerActiveSkuSummary, customersBySkuDepletion } from "@/lib/customer-sku-preview";
import { customerPurchaseStats } from "@/lib/customer-purchase-stats";
import { customerAcquisitionLabels } from "@/lib/customer-acquisition-display";

const columns = {
  id: "Mã khách",
  name: "Tên khách",
  phone: "Số điện thoại",
  birthDate: "Ngày sinh",
  owner: "Nhân viên",
  segment: "Phân nhóm",
  rfmGroup: "Nhóm RFM",
  healthGoal: "Mục tiêu sức khỏe",
  orders: "Số đơn",
  revenue: "Doanh thu",
  acquisitionSource: "Nguồn khách",
  activeSkus: "SKU đang dùng dự kiến",
  nextDepletion: "Ngày dự kiến hết gần nhất",
  averageOrderValue: "Giá trị trung bình mỗi đơn",
  lifetimeValue: "LTV lũy kế theo đơn đủ điều kiện",
  averagePurchaseGap: "Khoảng cách trung bình giữa các đơn (ngày)",
  lastOrder: "Đơn gần nhất",
  lastCare: "Lần chăm gần nhất",
  nextCare: "Lịch chăm sóc",
} as const;

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !["admin", "super_admin"].includes(user.role) || !hasPermission(user, "customers"))
    return new Response("Chỉ quản trị viên được xuất dữ liệu tổng.", {
      status: 403,
    });
  const p = request.nextUrl.searchParams;
  const { from, to, invalid, future } = customerDateRange(p.get("from") || undefined, p.get("to") || undefined, p.get("date") || undefined);
  if (invalid) return new Response("Chọn khoảng ngày hợp lệ. Ngày kết thúc phải bằng hoặc sau ngày bắt đầu.", { status: 400 });
  const [all, states, skuCustomers] = future ? [[], new Map(), null] as const : await Promise.all([listCustomers(p.get("q") || undefined, user), customerCareStates(),
    customersBySkuDepletion(p.get("depletion"), p.get("sku")).then(ids => ids ?? customersWhoBoughtSku(p.get("sku") || undefined))]);
  const skuIds = skuCustomers && new Set(skuCustomers);
  const purchaseCount = purchaseCountFilter(p.get("purchases"));
  const status = p.get("status");
  const customers = all.filter(
    (item) =>
      (!p.get("rfm") || item.rfmGroup === p.get("rfm")) &&
      (!skuIds || skuIds.has(item.id)) &&
      (!purchaseCount || (purchaseCount.$eq !== undefined ? item.orders === purchaseCount.$eq : item.orders >= 3)) &&
      (!p.get("owner") || item.owner === p.get("owner")) &&
      (!status || (states.get(item.id)?.status ?? "none") === (status === "done" ? "none" : status)) &&
      (!from || item.lastOrder >= from) &&
      (!to || item.lastOrder <= to),
  );
  const requested = p
    .getAll("fields")
    .filter((key): key is keyof typeof columns => key in columns);
  const selected = requested.length
    ? requested
    : (Object.keys(columns) as (keyof typeof columns)[]);
  const purchaseStats = selected.some(key => key === "averageOrderValue" || key === "averagePurchaseGap" || key === "lifetimeValue")
    ? await customerPurchaseStats(customers.map(customer => customer.id)) : null;
  const activeSkuSummary = selected.some(key => key === "activeSkus" || key === "nextDepletion")
    ? await customerActiveSkuSummary(customers.map(customer => customer.id)) : null;
  const acquisitionLabels = selected.includes("acquisitionSource") ? await customerAcquisitionLabels(customers) : null;
  const file = await createExcelFile(
    "Khách hàng",
    selected.map((key) => columns[key]),
    customers.map((item) => selected.map((key) =>
      key === "owner" ? item.haravanEmployee || item.owner : key === "nextCare" ? states.get(item.id)?.nextCare ?? ""
        : key === "averageOrderValue" || key === "averagePurchaseGap" || key === "lifetimeValue" ? purchaseStats?.get(item.id)?.[key] ?? ""
        : key === "activeSkus" || key === "nextDepletion" ? activeSkuSummary?.get(item.id)?.[key] ?? ""
        : key === "acquisitionSource" ? acquisitionLabels?.get(item.id) ?? "Chưa có dữ liệu" : item[key] ?? "",
    )),
  );
  return excelResponse(file, `danh-sach-khach-hang-${vietnamDateStamp()}.xlsx`);
}
