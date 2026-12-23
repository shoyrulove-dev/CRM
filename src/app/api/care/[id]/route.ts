import { NextRequest, NextResponse } from "next/server";
import { collections } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import type { CareTask, SalesOrder } from "@/lib/types";
import { orderCareLimit } from "@/lib/customer-sku-preview";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll, hasPermission } from "@/lib/session";
import { hasBrokenText, oneOf, validDate } from "@/lib/validation";
import { nextCareDate } from "@/lib/care-recurrence";
import { healthHoldMessage, isHealthHeld, openHealthHolds } from "@/lib/health-care-hold";
import { writeAudit } from "@/lib/audit";
import { isCareOccasion, isOccasionExpired } from "@/lib/care-occasion";
import { reportDay } from "@/lib/report-filters";
import { treatmentScheduleLimit } from "@/lib/sku-treatment-plan";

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
  const now = new Date().toISOString();
  const scope = { id, ...(canSeeAll(user) ? {} : { owner: user?.name }) };
  const task = await db.collection<CareTask>(collections.careTasks).findOne(scope);
  if (!task) return NextResponse.json({ error: "Không tìm thấy nhiệm vụ." }, { status: 404 });
  const endsOn = task.skuCareItems?.map(item => item.endsOn).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort()[0];
  const order = !task.scheduleLimit && !endsOn && task.orderId && !isCareOccasion(task) && (update.dueAt || task.recurrence && task.recurrence !== "none")
    ? await db.collection<SalesOrder>(collections.orders).findOne({ id: task.orderId, customerId: task.customerId })
    : null;
  const limit = task.scheduleLimit || (endsOn ? treatmentScheduleLimit(endsOn) : order ? await orderCareLimit(order, task.productSku) : undefined);
  if (update.dueAt && limit && reportDay(String(update.dueAt)) > limit)
    return NextResponse.json({ error: "Ngày hẹn không được vượt quá 180 ngày sau khi hết liệu trình." }, { status: 400 });
  if (task.customerId && (update.channel || update.dueAt || update.status === "due" || update.status === "overdue") && await db.collection(collections.customers).findOne({
    id: task.customerId, $or: [{ doNotContact: true }, ...(update.channel && update.channel !== "Zalo" ? [{ contactRefusalReason: "zalo-only" }] : [])],
  })) return NextResponse.json({ error: "Lịch hẹn không phù hợp với tùy chọn liên hệ của khách." }, { status: 409 });
  if (task.customerId && update.channel === "Gọi điện" && await db.collection(collections.customers).findOne({ id: task.customerId, careCallSuppressed: true }))
    return NextResponse.json({ error: "Khách đang tạm dừng gọi điện. Vui lòng chọn kênh nhắn tin." }, { status: 409 });
  let completionNote = "";
  if (update.status === "done") {
    if (task?.customerId && isHealthHeld(task, await openHealthHolds([task.customerId])))
      return NextResponse.json({ error: healthHoldMessage }, { status: 409 });
    if (task.customerId && task.status !== "done" && !isCareOccasion(task) &&
      !await db.collection(collections.careActivities).findOne({ customerId: task.customerId, taskId: task.id }, { projection: { _id: 1 } })) {
      await writeAudit(user, "blocked", "care_task_completion", id, null, { code: "CARE_LOG_REQUIRED" })
        .catch(error => console.error("Could not audit blocked care completion", id, error));
      return NextResponse.json({ code: "CARE_LOG_REQUIRED", error: "Lưu nhật ký chăm sóc trước khi hoàn thành lịch." }, { status: 409 });
    }
    if (task && isCareOccasion(task)) {
      if (isOccasionExpired(task.dueAt, Date.parse(now)))
        return NextResponse.json({ error: "Đã hết thời gian hoàn thành lịch dịp lễ." }, { status: 409 });
      completionNote = typeof body?.completionNote === "string" ? body.completionNote.trim() : "";
      if (completionNote.length > 500 || hasBrokenText([completionNote]))
        return NextResponse.json({ error: "Ghi chú cần tối đa 500 ký tự và đúng tiếng Việt." }, { status: 400 });
      const start = new Date(`${reportDay(task.dueAt)}T00:00:00+07:00`);
      const end = new Date(start.getTime() + 86400000);
      const activity = !completionNote && task.customerId && await db.collection(collections.careActivities).findOne({
        customerId: task.customerId, employee: task.owner, channel: { $in: ["Gọi điện", "Zalo", "SMS", "Facebook"] },
        $or: [{ occurredAt: reportDay(task.dueAt) }, { occurredAt: { $gte: start.toISOString(), $lt: end.toISOString(), $lte: now } }],
      });
      if (!completionNote && !activity)
        return NextResponse.json({ error: "Nhập ghi chú hoặc ghi nhận cuộc gọi, tin nhắn trong ngày." }, { status: 400 });
    }
  }
  const result = (await db.collection(collections.careTasks).findOneAndUpdate(
    { ...scope, status: { $nin: ["paused", "missed"] }, ...(update.status === "done" ? { dueAt: task.dueAt } : {}) },
    {
      $set: {
        ...update,
        ...(["dueAt", "purpose", "channel", "owner"].some((field) => field in update) ? { scheduleCustomized: true } : {}),
        updatedAt: now,
        ...(limit ? { scheduleLimit: limit } : {}),
        ...(update.status === "done" ? { completedAt: now } : {}),
        ...(completionNote ? { completionNote } : {}),
      },
    },
    { returnDocument: "after", projection: { _id: 0 } },
  )) as CareTask | null;
  if (!result)
    return NextResponse.json(
      { error: "Không tìm thấy nhiệm vụ." },
      { status: 404 },
    );
  if (update.status === "done" && task.status !== "done") {
    await writeAudit(user, "complete", "care_task_completion", id, { status: task.status }, { status: result.status })
      .catch(error => console.error("Could not audit care completion", id, error));
  }
  if (
    update.status === "done" &&
    result.recurrence &&
    result.recurrence !== "none" &&
    !isCareOccasion(result)
  ) {
    const nextValue = nextCareDate(result.dueAt, result.recurrence, result.intervalDays, result.recurrenceAnchorDay);
    if (!nextValue || (limit && reportDay(nextValue) > limit)) return NextResponse.json({ data: result });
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
