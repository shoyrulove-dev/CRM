import { NextRequest, NextResponse } from "next/server";
import { collections } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll, hasPermission } from "@/lib/session";
import { hasBrokenText } from "@/lib/validation";
import { validateCareOutcome } from "@/lib/care-outcome";
const allowed = [
  "channel",
  "purpose",
  "contactStatus",
  "result",
  "noPurchaseReason",
  "healthGoal",
  "satisfaction",
  "adverseReaction",
  "note",
  "productEndDate",
];
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!hasDatabase())
    return NextResponse.json(
      { error: "Kho dữ liệu chưa sẵn sàng." },
      { status: 503 },
    );
  const user = await getCurrentUser(),
    { id } = await params,
    body = await request.json().catch(() => null),
    update = Object.fromEntries(
      Object.entries(body || {}).filter(([k]) => allowed.includes(k)),
    ),
    filter = {
      id,
      ...(canSeeAll(user) ? {} : { employee: user?.name }),
    };
  if (!hasPermission(user, "care"))
    return NextResponse.json({ error: "Bạn không có quyền sửa nhật ký." }, { status: 403 });
  if (hasBrokenText(Object.values(update)))
    return NextResponse.json({ error: "Nội dung có ký tự bị lỗi. Vui lòng nhập lại bằng tiếng Việt." }, { status: 400 });
  const collection = (await getDatabase()).collection(collections.careActivities);
  if (["result", "noPurchaseReason", "note"].some(key => key in update)) {
    const existing = await collection.findOne(filter);
    if (!existing) return NextResponse.json({ error: "Không tìm thấy nhật ký." }, { status: 404 });
    const next = { ...existing, ...update };
    const error = validateCareOutcome(next.result, next.noPurchaseReason, next.note);
    if (error) return NextResponse.json({ error }, { status: 400 });
  }
  const result = await collection
    .findOneAndUpdate(
      filter,
      { $set: { ...update, updatedAt: new Date().toISOString() } },
      { returnDocument: "after", projection: { _id: 0 } },
    );
  return result
    ? NextResponse.json({ data: result })
    : NextResponse.json(
        { error: "Không tìm thấy hoặc bạn không được sửa nhật ký này." },
        { status: 404 },
      );
}
export async function DELETE(
  _: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!hasDatabase())
    return NextResponse.json(
      { error: "Kho dữ liệu chưa sẵn sàng." },
      { status: 503 },
    );
  const user = await getCurrentUser();
  if (!hasPermission(user, "care"))
    return NextResponse.json({ error: "Bạn không có quyền xóa nhật ký." }, { status: 403 });
  const { id } = await params,
    filter = {
      id,
      ...(canSeeAll(user) ? {} : { employee: user?.name }),
    },
    result = await (await getDatabase())
      .collection(collections.careActivities)
      .deleteOne(filter);
  return result.deletedCount
    ? NextResponse.json({ ok: true })
    : NextResponse.json(
        { error: "Không tìm thấy hoặc bạn không được xóa nhật ký này." },
        { status: 404 },
      );
}
