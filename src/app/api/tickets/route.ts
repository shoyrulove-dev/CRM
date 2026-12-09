import { NextRequest, NextResponse } from "next/server";
import { collections, listProductCatalog, listTickets } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll, hasPermission } from "@/lib/session";
import { writeAudit } from "@/lib/audit";
import { createHash, randomUUID } from "node:crypto";
import { cleanText, hasBrokenText, oneOf } from "@/lib/validation";
import { healthTicketFields, type HealthTicket } from "@/lib/health-ticket";
import { validDay } from "@/lib/month-range";

export async function GET() {
  const user = await getCurrentUser();
  if (!hasPermission(user, "tickets"))
    return NextResponse.json(
      { error: "Bạn không có quyền xem phiếu yêu cầu." },
      { status: 403 },
    );
  return NextResponse.json({
    data: await listTickets(user),
    source: hasDatabase() ? "mongodb" : "demo",
  });
}
export async function POST(request: NextRequest) {
  if (!hasDatabase())
    return NextResponse.json(
      { error: "Kho dữ liệu chưa sẵn sàng. Vui lòng liên hệ quản trị viên." },
      { status: 503 },
    );
  const body = await request.json().catch(() => null);
  const user = await getCurrentUser();
  if (!hasPermission(user, "tickets"))
    return NextResponse.json(
      { error: "Bạn không có quyền tạo phiếu yêu cầu." },
      { status: 403 },
    );
  if (!body?.customerId || !body?.title)
    return NextResponse.json(
      { error: "Khách hàng và nội dung là bắt buộc." },
      { status: 400 },
    );
  if (hasBrokenText([body.title, body.description, body.owner, body.resolution]))
    return NextResponse.json({ error: "Nội dung có ký tự bị lỗi. Vui lòng nhập lại bằng tiếng Việt." }, { status: 400 });
  let health: HealthTicket | undefined;
  if (body.health != null) {
    if (typeof body.health !== "object" || typeof body.health.medicalVisit !== "boolean" ||
      healthTicketFields.some(([field]) => typeof body.health[field] !== "string") ||
      hasBrokenText(healthTicketFields.map(([field]) => body.health[field]))) {
      return NextResponse.json({ error: "Thông tin liên quan sức khỏe chưa hợp lệ." }, { status: 400 });
    }
    const fields = Object.fromEntries(healthTicketFields.map(([key]) => [key, cleanText(body.health[key], key === "sku" || key === "lot" ? 120 : 1000)]));
    if (!fields.sku || !fields.symptoms || (fields.startedOn && !validDay(fields.startedOn))) {
      return NextResponse.json({ error: "Nhập mã SKU và triệu chứng. Kiểm tra ngày bắt đầu dùng nếu đã nhập." }, { status: 400 });
    }
    health = { ...fields, sku: fields.sku.toUpperCase(), medicalVisit: body.health.medicalVisit } as HealthTicket;
  }
  if (body.careReaction && (!health || healthTicketFields.some(([field]) => !health?.[field]?.trim())))
    return NextResponse.json({ error: "Nhập đủ thông tin sức khỏe trước khi tạo phiếu." }, { status: 400 });
  if (body.priority && !oneOf(body.priority, ["Thấp", "Bình thường", "Cao", "Khẩn cấp"] as const))
    return NextResponse.json({ error: "Mức ưu tiên không hợp lệ." }, { status: 400 });
  if (!oneOf(body.resolution, ["Thu hàng - Hoàn tiền", "Đổi hàng", "Điều chỉnh cách dùng", "Khác"] as const))
    return NextResponse.json({ error: "Hướng xử lý không hợp lệ." }, { status: 400 });
  const db = await getDatabase();
  const customer = await db.collection(collections.customers).findOne({
    id: body.customerId,
    ...(canSeeAll(user) ? {} : { owner: user!.name }),
  });
  if (!customer)
    return NextResponse.json(
      { error: "Khách hàng không thuộc phạm vi phụ trách của bạn." },
      { status: 403 },
    );
  const owner = canSeeAll(user) ? cleanText(body.owner || customer.owner || user!.name, 120) : user!.name;
  if (!(await db.collection(collections.users).findOne({ name: owner, active: true, archivedAt: { $exists: false } })))
    return NextResponse.json({ error: "Nhân viên phụ trách không tồn tại hoặc đã bị khóa." }, { status: 400 });
  const relatedOrder = body.orderCode
    ? await db.collection(collections.orders).findOne({ code: body.orderCode, customerId: customer.id })
    : null;
  if (body.orderCode && !relatedOrder)
    return NextResponse.json({ error: "Đơn hàng không thuộc khách hàng đã chọn." }, { status: 400 });
  const products = (relatedOrder?.products || []) as Array<{ sku?: string; name?: string; quantity?: number }>;
  if (health && relatedOrder && !products.some(item => item.sku?.trim().toUpperCase() === health!.sku))
    return NextResponse.json({ error: "SKU sức khỏe phải thuộc đơn đã chọn." }, { status: 400 });
  const returned = body.returnProductSku ? products.find((item) => item.sku === body.returnProductSku) : null;
  const exchanged = body.exchangeProductSku
    ? (await listProductCatalog()).find((item) => item.sku === body.exchangeProductSku)
    : null;
  if ((body.returnProductSku && !returned) || (body.exchangeProductSku && !exchanged))
    return NextResponse.json({ error: "Sản phẩm không thuộc đơn hàng đã chọn." }, { status: 400 });
  const retryKey = typeof body.requestId === "string" && /^[a-f0-9-]{36}$/i.test(body.requestId) ?
    createHash("sha256").update(JSON.stringify([user!.id, customer.id, body.requestId])).digest("hex").slice(0, 24) : "";
  const document = {
    id: `YC-${(retryKey || randomUUID().replaceAll("-", "").slice(0, 16)).toUpperCase()}`,
    customerId: body.customerId,
    customer: customer.name,
    title: cleanText(body.title, 200),
    description: cleanText(body.description, 5000),
    ...(health ? { health } : {}),
    ...(body.careReaction === true ? { careReaction: true } : {}),
    priority: body.priority || "Bình thường",
    status: "Chờ duyệt",
    owner,
    orderCode: relatedOrder?.code || "",
    returnProductSku: returned?.sku || "",
    returnProductName: returned?.name || "",
    returnQuantity: returned ? Math.max(1, Math.min(Number(body.returnQuantity || 1), Number(returned.quantity || 1))) : undefined,
    exchangeProductSku: exchanged?.sku || "",
    exchangeProductName: exchanged?.name || "",
    exchangeQuantity: exchanged ? Math.max(1, Number(body.exchangeQuantity || 1)) : undefined,
    resolution: [
      "Thu hàng - Hoàn tiền",
      "Đổi hàng",
      "Điều chỉnh cách dùng",
      "Khác",
    ].includes(body.resolution)
      ? body.resolution
      : "Khác",
    createdAt: new Date().toISOString(),
    updates: [],
  };
  try {
    await db.collection(collections.tickets).insertOne(document);
  } catch (error) {
    if (retryKey && (error as { code?: number }).code === 11000) {
      const saved = await db.collection(collections.tickets).findOne({ id: document.id, customerId: customer.id }, { projection: { _id: 0 } });
      if (saved) return NextResponse.json({ data: saved });
    }
    throw error;
  }
  await writeAudit(user, "create", "ticket", document.id, null, document);
  return NextResponse.json({ data: document }, { status: 201 });
}
