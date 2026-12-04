import { NextResponse } from "next/server";
import { writeAudit } from "@/lib/audit";
import { getCurrentUser } from "@/lib/current-user";
import { collections } from "@/lib/data-store";
import { giftSplitKey, giftSplitSignature } from "@/lib/order-gift-split";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { canSeeAll, hasPermission } from "@/lib/session";
import type { SalesOrder } from "@/lib/types";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "customers")) return fail("Bạn không có quyền đối soát.", 403);
  if (!hasDatabase()) return fail("Cơ sở dữ liệu chưa sẵn sàng.", 503);
  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const index = body?.index, giftUnits = body?.giftUnits;
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(giftUnits) || giftUnits < 0)
    return fail("Số lượng tặng phải là số nguyên từ 0 trở lên.", 400);
  const orders = (await getDatabase()).collection<SalesOrder>(collections.orders);
  const order = await orders.findOne({ id, haravanId: { $type: "string", $ne: "" } });
  const line = order?.products?.[index];
  if (!order || !line) return fail("Không tìm thấy dòng sản phẩm.", 404);
  if (giftUnits > line.quantity) return fail("Số lượng tặng vượt số lượng trên đơn.", 400);
  const signature = giftSplitSignature(line);
  const key = giftSplitKey(line, index);
  if (signature !== body.signature || key !== body.lineKey) return fail("Dòng sản phẩm vừa thay đổi. Hãy tải lại hồ sơ.", 409);
  const path = `giftSplits.${key}`;
  const next = { signature, giftUnits };
  const result = await orders.updateOne({
    _id: order._id, [`products.${index}.sku`]: line.sku, [`products.${index}.quantity`]: line.quantity,
    [`products.${index}.unitPrice`]: line.unitPrice, [`products.${index}.discount`]: line.discount,
    [`products.${index}.haravanLineId`]: line.haravanLineId ?? { $exists: false },
    [path]: order.giftSplits?.[key] ?? { $exists: false },
  }, { $set: { [path]: next } });
  if (!result.matchedCount) return fail("Dòng đối soát vừa thay đổi. Hãy tải lại hồ sơ.", 409);
  if (result.modifiedCount) await writeAudit(user, "update", "order_gift_split", id, order.giftSplits?.[key], { index, lineKey: key, sku: line.sku, ...next });
  return NextResponse.json({ ok: true });
}
