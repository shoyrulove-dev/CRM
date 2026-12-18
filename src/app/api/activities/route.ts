import { NextRequest, NextResponse } from "next/server";
import { collections } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { getCurrentUser } from "@/lib/current-user";
import { writeAudit } from "@/lib/audit";
import { canSeeAll, hasPermission } from "@/lib/session";
import { cleanText, hasBrokenText } from "@/lib/validation";
import { createEntityId } from "@/lib/entity-id";
import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { noPurchaseReasons, validateCareOutcome } from "@/lib/care-outcome";
import { orderCareLimit } from "@/lib/customer-sku-preview";
import { rollingCareQueue } from "@/lib/care-queue";
import { dayBounds } from "@/lib/month-range";
import { reportDay } from "@/lib/report-filters";
import { healthHoldMessage, isHealthHeld, openHealthHolds } from "@/lib/health-care-hold";
import type { CareTask, SalesOrder } from "@/lib/types";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "care")) {
    return NextResponse.json({ error: "Bạn không có quyền xem lịch chăm sóc." }, { status: 403 });
  }
  const customerId = request.nextUrl.searchParams.get("customerId");
  if (!customerId || !hasDatabase()) return NextResponse.json({ tasks: [] });
  const db = await getDatabase();
  const scope = canSeeAll(user) ? {} : { owner: user.name };
  const customer = await db.collection(collections.customers).findOne({ id: customerId, ...scope }, { projection: { _id: 1 } });
  if (!customer) return NextResponse.json({ error: "Khách hàng không thuộc phạm vi phụ trách." }, { status: 403 });
  const today = reportDay(new Date().toISOString());
  const tasks = await db.collection(collections.careTasks).aggregate<CareTask>([
    { $match: { customerId, ...scope, status: { $in: ["due", "overdue"] }, deletedAt: { $exists: false } } },
    ...rollingCareQueue(dayBounds(today)!.$gte),
    { $project: { _id: 0, id: 1, purpose: 1, dueAt: 1, productSku: 1, customerId: 1, skuCareStep: 1, skuCareItems: 1 } },
  ]).toArray();
  const holds = await openHealthHolds([customerId]);
  return NextResponse.json({ tasks: tasks.filter(task => !isHealthHeld(task, holds)) });
}

export async function POST(request: NextRequest) {
  if (!hasDatabase())
    return NextResponse.json(
      { error: "Kho dữ liệu chưa sẵn sàng. Vui lòng liên hệ quản trị viên." },
      { status: 503 },
    );
  const body = await request.json().catch(() => null);
  if (hasBrokenText([body?.purpose, body?.note, body?.employee, body?.result, body?.noPurchaseReason, body?.healthGoal]))
    return NextResponse.json({ error: "Nội dung có ký tự bị lỗi. Vui lòng nhập lại bằng tiếng Việt." }, { status: 400 });
  if (
    !body?.customerId ||
    !body?.purpose ||
    !body?.channel ||
    !body?.contactStatus ||
    !body?.result
  )
    return NextResponse.json(
      { error: "Vui lòng nhập đủ thông tin bắt buộc." },
      { status: 400 },
    );
  const db = await getDatabase();
  const user = await getCurrentUser();
  if (!hasPermission(user, "care"))
    return NextResponse.json(
      { error: "Bạn không có quyền ghi nhận chăm sóc." },
      { status: 403 },
    );
  const customer = await db.collection(collections.customers).findOne({
    id: body.customerId,
    ...(canSeeAll(user) ? {} : { owner: user?.name }),
  });
  if (!customer)
    return NextResponse.json(
      { error: "Khách hàng không thuộc phạm vi phụ trách của bạn." },
      { status: 403 },
    );
  const careOptions = await db.collection(collections.settings).findOne({ id: "care_options" });
  const outcomeError = validateCareOutcome(body.result, body.noPurchaseReason, body.note, [...noPurchaseReasons, ...(careOptions?.options?.noPurchaseReason ?? [])]);
  if (outcomeError) return NextResponse.json({ error: outcomeError }, { status: 400 });
  const stopUsing = body.stopUsing === "on";
  const stopReason = "Khách từ chối do chưa thấy hiệu quả";
  if (stopUsing && (body.result !== "Từ chối" || body.followUpAt || body.adverseReaction))
    return NextResponse.json({ error: "Lựa chọn ngưng sử dụng không phù hợp với kết quả chăm sóc." }, { status: 400 });
  const followUpAt = typeof body.followUpAt === "string" && Number.isFinite(Date.parse(body.followUpAt))
    ? new Date(body.followUpAt).toISOString() : "";
  if (body.followUpAt && (!followUpAt || followUpAt <= new Date().toISOString()))
    return NextResponse.json({ error: "Chọn ngày giờ hẹn trong tương lai." }, { status: 400 });
  const followUpChannel = customer.contactRefusalReason === "zalo-only" ? "Zalo" : body.followUpChannel === "same" ? body.channel : "Gọi điện";
  if (followUpAt && (customer.doNotContact || customer.inactivityArchivedAt || customer.carePausedReason ||
      (customer.careCallSuppressed && followUpChannel === "Gọi điện")))
    return NextResponse.json({ error: "Khách đang ngưng chăm sóc hoặc không nhận kênh hẹn này." }, { status: 409 });
  if (!body.adverseReaction && (body.interactionTab === "complaint" || body.result === "Yêu cầu đổi trả")) {
    const request = typeof body.requestId === "string" && /^[a-f0-9-]{36}$/i.test(body.requestId)
      ? createHash("sha256").update(JSON.stringify([user!.id, customer.id, body.requestId])).digest("hex").slice(0, 24).toUpperCase()
      : "";
    if (!request || body.healthTicketId !== `YC-${request}` || !await db.collection(collections.tickets).findOne({
      id: body.healthTicketId, customerId: customer.id,
    })) return NextResponse.json({ error: "Tạo phiếu yêu cầu trước khi hoàn tất ghi nhận phản ánh." }, { status: 400 });
  }
  if (body.adverseReaction && (!String(body.note || "").trim() || !body.healthTicketId || !await db.collection(collections.tickets).findOne({
    id: body.healthTicketId, customerId: customer.id, careReaction: true, "health.sku": { $type: "string" },
    ...(canSeeAll(user) ? {} : { owner: user!.name }),
  }))) return NextResponse.json({ error: "Cần ghi chú chi tiết và tạo phiếu sức khỏe cho khách trước khi hoàn tất." }, { status: 400 });
  if (body.orderId && !await db.collection(collections.orders).findOne({ id: body.orderId, customerId: customer.id, ...(body.result === "Mua lại" ? { status: "Mua hàng", deliveryState: { $ne: "returned" } } : {}) }))
    return NextResponse.json({ error: "Đơn hàng không thuộc khách hàng này." }, { status: 400 });
  const followUpTask = followUpAt ? await db.collection<CareTask>(collections.careTasks).findOne({
    ...(body.taskId ? { id: body.taskId } : {}), customerId: customer.id, status: { $in: ["due", "overdue"] },
    deletedAt: { $exists: false }, ...(canSeeAll(user) ? {} : { owner: user!.name }),
  }, { sort: { followUpPriority: -1, dueAt: 1 } }) : null;
  const limitOrderId = followUpTask?.orderId || body.orderId;
  const limitOrder = followUpAt && !followUpTask?.scheduleLimit && limitOrderId
    ? await db.collection<SalesOrder>(collections.orders).findOne({ id: limitOrderId, customerId: customer.id }) : null;
  const scheduleLimit = followUpTask?.scheduleLimit || (limitOrder ? await orderCareLimit(limitOrder, followUpTask?.productSku) : "");
  if (followUpAt && scheduleLimit && reportDay(followUpAt) > scheduleLimit)
    return NextResponse.json({ error: "Ngày hẹn vượt quá 180 ngày sau khi hết liệu trình." }, { status: 400 });
  const activityCollection = db.collection(collections.careActivities);
  const hasRequestId = typeof body.requestId === "string" && /^[a-f0-9-]{36}$/i.test(body.requestId);
  const activityKey = hasRequestId ? new ObjectId(createHash("sha256").update(JSON.stringify(
    [user!.id, body.taskId || customer.id, body.requestId],
  )).digest("hex").slice(0, 24)) : undefined;
  if (body.taskId !== undefined) {
    if (typeof body.taskId !== "string" || !hasRequestId)
      return NextResponse.json({ error: "Yêu cầu ghi nhận lịch không hợp lệ." }, { status: 400 });
    const task = await db.collection<CareTask>(collections.careTasks).findOne({
      id: body.taskId,
      customerId: customer.id,
      ...(canSeeAll(user) ? {} : { owner: user!.name }),
    });
    if (!task)
      return NextResponse.json({ error: "Lịch chăm sóc không thuộc phạm vi truy cập." }, { status: 404 });

    if (!body.adverseReaction && isHealthHeld(task, await openHealthHolds([customer.id])))
      return NextResponse.json({ error: healthHoldMessage }, { status: 409 });
    if (body.orderId && !await db.collection(collections.orders).findOne({ id: body.orderId, customerId: customer.id }))
      return NextResponse.json({ error: "Đơn hàng không thuộc khách hàng này." }, { status: 400 });
  }
  const occurredAt = body.occurredAt || new Date().toISOString();
  if (typeof occurredAt !== "string" || !Number.isFinite(Date.parse(occurredAt)))
    return NextResponse.json({ error: "Thời gian chăm sóc không hợp lệ." }, { status: 400 });
  const careAttempt =
    (await db
      .collection(collections.careActivities)
      .countDocuments({ customerId: body.customerId })) + 1;
  let dueOffsetDays: number | undefined;
  let repurchaseTimely: boolean | undefined;
  if (body.productEndDate) {
    dueOffsetDays = Math.floor(
      (new Date(occurredAt).getTime() -
        new Date(body.productEndDate).getTime()) /
        86400000,
    );
    if (String(body.purpose).includes("Nhắc tái mua"))
      repurchaseTimely = dueOffsetDays >= -7 && dueOffsetDays <= 3;
  }
  const document = {
    id: createEntityId("NK"),
    customerId: body.customerId,
    orderId: body.orderId || "",
    careContextOrderId: typeof body.careContextOrderId === "string" ? body.careContextOrderId.slice(0, 120) : "",
    ...(body.taskId ? { taskId: body.taskId } : {}),
    careAttempt,
    occurredAt,
    channel: body.channel,
    purpose: body.purpose,
    contactStatus: body.contactStatus,
    result: body.result,
    ...(stopUsing ? { stopUsing: true } : {}),
    awaitingPurchaseOrder: body.result === "Mua lại" && !body.orderId,
    ...(followUpAt ? { followUpAt, followUpChannel, followUpTaskId: followUpTask?.id, followUpScheduleLimit: scheduleLimit, followUpOrderId: limitOrderId, followUpOwner: followUpTask?.owner || customer.owner } : {}),
    ...(body.healthTicketId ? { linkedTicketId: body.healthTicketId } : {}),
    ...(body.pinNote === "on" && String(body.note || "").trim() ? { pinnedAt: new Date().toISOString() } : {}),
    noPurchaseReason: body.noPurchaseReason || "",
    healthGoal: body.healthGoal || "",
    purchaseChannel: body.purchaseChannel || "",
    productEndDate: body.productEndDate || "",
    dueOffsetDays,
    repurchaseTimely,
    usageStatus: cleanText(body.usageStatus, 120),
    customerFeedback: cleanText(body.customerFeedback, 120),
    satisfaction: body.satisfaction ? Number(body.satisfaction) : undefined,
    adverseReaction: Boolean(body.adverseReaction),
    note: body.note || "",
    employee:
      canSeeAll(user)
        ? body.employee || user!.name
        : user?.name || "Chưa phân công",
    createdAt: new Date().toISOString(),
  };
  let saved = document;
  let inserted = true;
  try {
    await activityCollection.insertOne(activityKey ? { ...document, _id: activityKey } : document);
  } catch (error) {
    if (activityKey && (error as { code?: number }).code === 11000) {
      const existing = await activityCollection.findOne({ _id: activityKey }, { projection: { _id: 0 } });
      if (!existing) throw error;
      saved = existing as unknown as typeof document;
      inserted = false;
    } else throw error;
  }
  if (saved.followUpAt) {
    const tasks = db.collection(collections.careTasks);
    const id = `FOLLOW-${saved.id}`;

    await tasks.updateOne({ id }, { $setOnInsert: {
      id, customerId: customer.id, customer: customer.name, phone: customer.phone, owner: saved.followUpOwner || customer.owner,
      source: "manual", status: "due", channel: saved.followUpChannel, purpose: saved.purpose,
      dueAt: saved.followUpAt, createdAt: saved.createdAt, orderId: saved.followUpOrderId || "",
      ...(saved.followUpScheduleLimit ? { scheduleLimit: saved.followUpScheduleLimit } : {}),
      followUpPriority: 1, ...(saved.followUpTaskId ? { replacesTaskId: saved.followUpTaskId } : {}),
    } }, { upsert: true });
    const replaced = (await tasks.findOne({ id }, { projection: { replacesTaskId: 1 } }))?.replacesTaskId;
    if (replaced) await tasks.updateOne({ id: replaced, customerId: customer.id, status: { $in: ["due", "overdue"] } },
      { $set: { status: "paused", pauseReason: "Đã dời lịch", followUpReplacementId: id, updatedAt: document.createdAt } });
  }
  if (saved.stopUsing) {
    await db.collection(collections.customers).updateOne({ id: customer.id, carePausedReason: { $in: [null, "", stopReason] } },
      { $set: { carePausedReason: stopReason, nextCare: "", status: "done" } });
    await db.collection(collections.careTasks).updateMany({ customerId: customer.id, deletedAt: { $exists: false }, $or: [
      { status: { $in: ["due", "overdue"] } }, { status: "paused", groupedInto: { $type: "string" } },
    ] }, { $set: { status: "paused", pauseReason: stopReason, updatedAt: saved.createdAt }, $unset: { groupedInto: "", groupedPurposes: "" } });
  }
  if (!inserted) return NextResponse.json({ data: saved });
  const nextCareDate = new Date(occurredAt);
  nextCareDate.setDate(nextCareDate.getDate() + 30);
  await db
    .collection(collections.customers)
    .updateOne(
      { id: body.customerId },
      {
        $set: {
          lastCare: occurredAt,
          nextCare: stopUsing || customer.doNotContact ? "" : followUpAt || nextCareDate.toISOString(),
          status: stopUsing || customer.doNotContact ? "done" : "due",
        },
      },
    );
  await writeAudit(
    user,
    "create",
    "care_activity",
    document.id,
    null,
    document,
  );
  return NextResponse.json({ data: document }, { status: 201 });
}
