import { NextRequest, NextResponse } from "next/server";
import { collections } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import type { CareTask } from "@/lib/types";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll, hasPermission } from "@/lib/session";
import { hasBrokenText, oneOf, validDate } from "@/lib/validation";
import { nextCareDate } from "@/lib/care-recurrence";
import { healthHoldMessage, isHealthHeld, openHealthHolds } from "@/lib/health-care-hold";
import { writeAudit } from "@/lib/audit";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!hasDatabase())
    return NextResponse.json(
      { error: "Kho dữ liệu chưa sẵn sàng. Vui lòng liên hệ quản trị viên." },
      { status: 503 },
    );
  const { id } = await context.params;
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "care"))
    return NextResponse.json(
      { error: "Bạn không có quyền cập nhật lịch chăm sóc." },
      { status: 403 },
    );
  const body = await request.json().catch(() => null);
  if (hasBrokenText([body?.purpose, body?.owner, body?.channel, body?.customer]))
    return NextResponse.json({ error: "Nội dung có ký tự bị lỗi. Vui lòng nhập lại bằng tiếng Việt." }, { status: 400 });
  if (body?.owner && !canSeeAll(user) && body.owner !== user?.name)
    return NextResponse.json({ error: "Bạn không có quyền chuyển lịch cho nhân viên khác." }, { status: 403 });
  if (body?.status && !oneOf(body.status, ["due", "overdue", "done"] as const))
    return NextResponse.json({ error: "Trạng thái lịch không hợp lệ." }, { status: 400 });
  if (body?.dueAt !== undefined && !validDate(body.dueAt))
    return NextResponse.json({ error: "Ngày chăm sóc không hợp lệ." }, { status: 400 });
  const allowed = [
    "status",
    "owner",
    "dueAt",
    "purpose",
    "channel",
    "customer",
    "phone",
  ];
  const update = Object.fromEntries(
    Object.entries(body || {}).filter(([key]) => allowed.includes(key)),
  );
  if (!Object.keys(update).length)
    return NextResponse.json(
      { error: "Không có dữ liệu hợp lệ." },
      { status: 400 },
    );
  const db = await getDatabase();
  if (update.status === "done") {
    const task = await db.collection<CareTask>(collections.careTasks).findOne({ id, ...(canSeeAll(user) ? {} : { owner: user?.name }) });
    if (task?.customerId && isHealthHeld(task, await openHealthHolds([task.customerId])))
      return NextResponse.json({ error: healthHoldMessage }, { status: 409 });
  }
  const now = new Date().toISOString();
  const result = (await db.collection(collections.careTasks).findOneAndUpdate(
    { id, status: { $ne: "paused" }, ...(canSeeAll(user) ? {} : { owner: user?.name }) },
    {
      $set: {
        ...update,
        ...(["dueAt", "purpose", "channel", "owner"].some((field) => field in update) ? { scheduleCustomized: true } : {}),
        updatedAt: now,
        ...(update.status === "done" ? { completedAt: now } : {}),
      },
    },
    { returnDocument: "after", projection: { _id: 0 } },
  )) as CareTask | null;
  if (!result)
    return NextResponse.json(
      { error: "Không tìm thấy nhiệm vụ." },
      { status: 404 },
    );
  if (
    update.status === "done" &&
    result.recurrence &&
    result.recurrence !== "none" &&
    result.source !== "birthday" && result.source !== "holiday"
  ) {
    const nextValue = nextCareDate(result.dueAt, result.recurrence, result.intervalDays, result.recurrenceAnchorDay);
    if (!nextValue) return NextResponse.json({ data: result });
    const nextDue = new Date(nextValue);
    const nextId = `${result.id}-R-${nextDue.toISOString().slice(0, 10)}`;
    await db.collection(collections.careTasks).updateOne(
      { id: nextId },
      {
        $setOnInsert: {
          ...result,
          id: nextId,
          dueAt: nextDue.toISOString(),
          status: "due",
          completedAt: null,
          createdAt: now,
          parentTaskId: result.id,
        },
      },
      { upsert: true },
    );
  }
  return NextResponse.json({ data: result });
}

export async function DELETE(
  _: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!hasDatabase())
    return NextResponse.json(
      { error: "Kho dữ liệu chưa sẵn sàng." },
      { status: 503 },
    );
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "care"))
    return NextResponse.json(
      { error: "Bạn không có quyền xóa lịch chăm sóc." },
      { status: 403 },
    );
  const { id } = await context.params;
  const now = new Date().toISOString();
  const result = await (await getDatabase())
    .collection(collections.careTasks)
    .findOneAndUpdate({
      id,
      deletedAt: { $exists: false },
      ...(canSeeAll(user) ? {} : { owner: user?.name }),
    }, { $set: { status: "paused", deletedAt: now, deletedBy: user.id, scheduleCustomized: true, updatedAt: now },
      $unset: { groupedInto: "", pauseReason: "" } }, { returnDocument: "before" });
  if (result) await writeAudit(user, "delete", "care_task", id, { status: result.status, dueAt: result.dueAt }, { deletedAt: now });
  return result
    ? NextResponse.json({ ok: true })
    : NextResponse.json(
        { error: "Không tìm thấy lịch hoặc bạn không được xóa lịch này." },
        { status: 404 },
      );
}
