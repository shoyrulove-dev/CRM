import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll } from "@/lib/session";
import { collections } from "@/lib/data-store";
import { getDatabase } from "@/lib/mongodb";
import { summarizeSkuPurchases } from "@/lib/customer-sku-preview";
import { skuCareSettingsId, skuCareWorkday, skuCycleCollection, skuUsageCycle, type SkuCycleConfig } from "@/lib/sku-usage-cycle";
import { treatmentPlan, skuTreatmentStart, treatmentStart, usesTreatmentPlan } from "@/lib/sku-treatment-plan";
import { reportDay } from "@/lib/report-filters";
import type { SalesOrder } from "@/lib/types";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!canSeeAll(user) || user?.mustChangePassword) return NextResponse.json({ error: "Không có quyền." }, { status: 403 });
  const code = (request.nextUrl.searchParams.get("code") || "").trim().replace(/^#/, "");
  if (!code || code.length > 100) return NextResponse.json({ error: "Nhập mã đơn cần đối chiếu." }, { status: 400 });
  const db = await getDatabase();
  const orders = db.collection<SalesOrder>(collections.orders);
  const order = await orders.findOne({ code: { $in: [code, `#${code}`] } });
  if (!order) return NextResponse.json({ error: "Không tìm thấy đơn." }, { status: 404 });
  const day = reportDay(order.orderDate);
  if (!day) return NextResponse.json({ error: "Đơn chưa có ngày mua hợp lệ." }, { status: 400 });
  const [configs, settings, current, earlier] = await Promise.all([
    db.collection<SkuCycleConfig>(skuCycleCollection).find().toArray(),
    db.collection(collections.settings).findOne({ id: skuCareSettingsId }),
    db.collection(collections.careTasks).find({ orderId: order.id, deletedAt: { $exists: false } },
      { projection: { _id: 0, id: 1, purpose: 1, dueAt: 1, status: 1, source: 1, productSku: 1, groupedInto: 1 } })
      .sort({ dueAt: 1, id: 1 }).toArray(),
    order.customerId ? orders.find({ customerId: order.customerId, orderDate: { $lt: day }, status: "Mua hàng",
      deliveryState: { $nin: ["returned", "not_shipped"] } }, { projection: { orderDate: 1, id: 1, products: 1 } }).toArray() : [],
  ]);
  const configured = new Map(configs.map(config => [config._id, config]));
  const earlierSkus = new Set(summarizeSkuPurchases(earlier, configured).map(([sku]) => sku));
  const start = treatmentStart({ ...order, orderDate: day });
  const holidays = new Set<string>(settings?.holidays ?? []);
  const proposed = summarizeSkuPurchases([order], configured).map(([sku, row]) => {
    const skuStart = skuTreatmentStart(sku, day, start);
    const cycle = skuUsageCycle(row.purchases.map(purchase => ({ ...purchase, deliveredOn: skuStart })));
    return { sku, quantity: row.lastQuantity, endsOn: cycle?.endsOn,
      steps: cycle ? treatmentPlan(sku, skuStart, cycle.endsOn, row.lastQuantity, earlierSkus.has(sku), false, configured.get(sku))
        .map(step => ({ ...step, day: skuCareWorkday(step.day, holidays) })) : [] };
  });
  return NextResponse.json({ code: order.code, day, deliveredOn: order.deliveredOn, start, legacy: !usesTreatmentPlan({ ...order, orderDate: day }), current, proposed });
}
