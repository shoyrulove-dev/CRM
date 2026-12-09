import { NextRequest, NextResponse } from "next/server";
import { careOccasions } from "@/lib/care-occasion";
import { orderCareLimit } from "@/lib/customer-sku-preview";
import { reportDay } from "@/lib/report-filters";
import type { SalesOrder } from "@/lib/types";
import { healthHoldMessage, isHealthHeld, openHealthHolds } from "@/lib/health-care-hold";
import { collections, listCareTasks } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll, hasPermission } from "@/lib/session";
import { cleanText, hasBrokenText, oneOf, validDate } from "@/lib/validation";
import { writeAudit } from "@/lib/audit";
import { randomUUID } from "node:crypto";
import { recurrenceOptions } from "@/lib/care-recurrence";
const channels = ["Gọi điện", "Zalo", "Facebook", "SMS", "Trực tiếp"] as const;
export async function GET() {
  const user = await getCurrentUser();
  if (!hasPermission(user, "care"))
    return NextResponse.json(
      { error: "Bạn không có quyền xem lịch chăm sóc." },
      { status: 403 },
    );
  return NextResponse.json({
    data: await listCareTasks(user),
    source: hasDatabase() ? "mongodb" : "demo",
  });
}
export async function POST(request: NextRequest) {
  if (!hasDatabase())
    return NextResponse.json(
      { error: "Kho dữ liệu chưa sẵn sàng." },
      { status: 503 },
    );
  const body = await request.json().catch(() => null),
    user = await getCurrentUser();
  if (hasBrokenText([body?.purpose, body?.owner, body?.channel]))
    return NextResponse.json({ error: "Nội dung có ký tự bị lỗi. Vui lòng nhập lại bằng tiếng Việt." }, { status: 400 });
  if (!hasPermission(user, "care"))
    return NextResponse.json(
      { error: "Bạn không có quyền tạo lịch chăm sóc." },
      { status: 403 },
    );
  if (!body?.customerId || !body?.purpose || (!body?.dueAt && !body?.baseDate))
    return NextResponse.json(
      { error: "Vui lòng chọn khách hàng, nội dung và ngày chăm sóc." },
      { status: 400 },
    );
  const db = await getDatabase(),
    customer = await db
      .collection(collections.customers)
      .findOne({
        id: body.customerId,
        ...(canSeeAll(user) ? {} : { owner: user!.name }),
      });
  if (!customer)
    return NextResponse.json(
      { error: "Khách hàng không thuộc phạm vi phụ trách của bạn." },
      { status: 403 },
    );
  const relatedOrder = body.orderId
    ? await db.collection<SalesOrder>(collections.orders).findOne({ id: body.orderId, customerId: customer.id })
    : null;
  if (body.orderId && !relatedOrder)
    return NextResponse.json({ error: "Đơn hàng không thuộc khách hàng đã chọn." }, { status: 400 });
  const relatedProduct = body.productSku && relatedOrder
    ? (relatedOrder.products || []).find((item: { sku?: string }) => item.sku === body.productSku)
    : null;
  if (body.productSku && !relatedProduct)
    return NextResponse.json({ error: "Sản phẩm không thuộc đơn hàng đã chọn." }, { status: 400 });
  let dueAt = body.dueAt;
  if (!dueAt && body.baseDate) {
    const date = new Date(`${body.baseDate}T09:00:00+07:00`);
    date.setDate(date.getDate() + Number(body.offsetDays || 0));
    dueAt = date.toISOString();
  }
  if (!validDate(dueAt) || !oneOf(body.channel || "Gọi điện", channels))
    return NextResponse.json(
      { error: "Ngày hoặc kênh chăm sóc không hợp lệ." },
      { status: 400 },
    );
  dueAt = new Date(dueAt).toISOString();
  const occasion = careOccasions.find(value => value === body.occasion);
  const scheduleLimit = relatedOrder && !occasion ? await orderCareLimit(relatedOrder, relatedProduct?.sku) : undefined;
  if (scheduleLimit && reportDay(dueAt) > scheduleLimit)
    return NextResponse.json({ error: "Ngày hẹn không được vượt quá 180 ngày sau khi hết liệu trình." }, { status: 400 });
  const owner =
    canSeeAll(user)
      ? cleanText(body.owner || user!.name, 120)
      : user?.name || "Chưa phân công";
  if (
    !(await db
      .collection(collections.users)
      .findOne({ name: owner, active: true }))
  )
    return NextResponse.json(
      { error: "Nhân viên phụ trách không tồn tại hoặc đã bị khóa." },
      { status: 400 },
    );
  const document = {
    id: `CS-${randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`,
    customerId: customer.id,
    customer: customer.name,
    phone: customer.phone,
    purpose: cleanText(body.purpose, 200),
    note: cleanText(body.note, 2000),
    owner,
    dueAt,
    offsetDays: Number(body.offsetDays || 0) || undefined,
    channel: body.channel || "Gọi điện",
    recurrence: Object.keys(recurrenceOptions).includes(body.recurrence)
      ? body.recurrence
      : "none",
    intervalDays: Math.min(3650, Math.max(1, Math.floor(Number(body.intervalDays) || 1))),
    recurrenceAnchorDay: new Date(new Date(dueAt).getTime() + 7 * 3600000).getUTCDate(),
    orderId: relatedOrder?.id || "",
    orderCode: relatedOrder?.code || "",
    productSku: relatedProduct?.sku || "",
    productName: relatedProduct?.name || "",
    status: "due",
    source: "manual",
    ...(occasion ? { occasion } : {}),
    ...(scheduleLimit ? { scheduleLimit } : {}),
    createdAt: new Date().toISOString(),
  };
  if (customer.carePausedReason)
    return NextResponse.json({ error: "Khách đã ngưng chăm sóc." }, { status: 409 });
  if (customer.doNotContact || (customer.contactRefusalReason === "zalo-only" && document.channel !== "Zalo"))
    return NextResponse.json({ error: "Kênh nhắc không phù hợp với tùy chọn liên hệ của khách." }, { status: 409 });
  if (customer.careCallSuppressed && document.channel === "Gọi điện")
    return NextResponse.json({ error: "Khách đang tạm dừng gọi điện. Vui lòng chọn kênh nhắn tin." }, { status: 409 });
  if (isHealthHeld(document, await openHealthHolds([customer.id])))
    return NextResponse.json({ error: healthHoldMessage }, { status: 409 });
  await db.collection(collections.careTasks).insertOne(document);
  await writeAudit(user, "create", "care_task", document.id, null, document);
  return NextResponse.json({ data: document }, { status: 201 });
}
