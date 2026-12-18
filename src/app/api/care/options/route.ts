import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll, hasPermission } from "@/lib/session";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { collections } from "@/lib/data-store";
import { careOptionGroups, defaultCareOptions, type CareOptions } from "@/lib/care-options";
import { hasBrokenText } from "@/lib/validation";

export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "care"))
    return NextResponse.json({ error: "Bạn không có quyền xem danh mục." }, { status: 403 });
  const row = hasDatabase() ? await (await getDatabase()).collection(collections.settings).findOne({ id: "care_options" }) : null;
  return NextResponse.json({ options: row?.options ?? defaultCareOptions });
}

export async function PUT(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user))
    return NextResponse.json({ error: "Chỉ quản trị viên được sửa danh mục." }, { status: 403 });
  if (!hasDatabase()) return NextResponse.json({ error: "Kho dữ liệu chưa sẵn sàng." }, { status: 503 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body))
    return NextResponse.json({ error: "Danh mục không hợp lệ." }, { status: 400 });
  const options: CareOptions = {};
  for (const key of Object.keys(careOptionGroups) as (keyof CareOptions)[]) {
    const values: unknown = body[key];
    if (!Array.isArray(values) || values.length > 30 ||
      values.some(value => typeof value !== "string" || !value.trim() || value.length > 120 || /[;\r\n]/.test(value)) ||
      hasBrokenText(values))
      return NextResponse.json({ error: "Mỗi nhóm nhận tối đa 30 mục, mỗi mục tối đa 120 ký tự và không chứa dấu chấm phẩy." }, { status: 400 });
    options[key] = [...new Set((values as string[]).map(value => value.trim()))];
  }
  await (await getDatabase()).collection(collections.settings).updateOne(
    { id: "care_options" }, { $set: { options, updatedAt: new Date().toISOString(), updatedBy: user.id } }, { upsert: true },
  );
  return NextResponse.json({ options });
}
