import { NextRequest } from "next/server";
import { previewCareCleanup } from "@/lib/care-cleanup-preview";
import { getCurrentUser } from "@/lib/current-user";
import { createExcelFile, excelResponse } from "@/lib/excel";
import { canSeeAll, hasPermission } from "@/lib/session";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "care"))
    return new Response("Chỉ quản trị viên được xuất bản xem trước dọn lịch.", { status: 403 });
  const params = request.nextUrl.searchParams;
  const preview = await previewCareCleanup({
    owner: params.get("owner")?.trim().slice(0, 120),
    segment: params.get("segment")?.trim().slice(0, 120),
  });
  if (!preview) return new Response("Cơ sở dữ liệu chưa sẵn sàng.", { status: 503 });
  const labels = { archive: "Đề xuất lưu trữ", reschedule: "Đề xuất dời hạn", review: "Cần rà lại" };
  const file = await createExcelFile("Xem trước dọn lịch", ["Mã lịch", "Nội dung", "Khách hàng", "Ngày hẹn", "Phụ trách", "Đề xuất"],
    preview.changes.map(row => [row.id, row.purpose, row.customer, row.day, row.owner, labels[row.action]]));
  return excelResponse(file, `xem-truoc-don-lich-${preview.today}.xlsx`);
}
