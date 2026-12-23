import { pauseInvalidOrderCare } from "./returned-order-care";
import "server-only";
import { randomUUID } from "node:crypto";
import { collections, customerPhoneKey, ensureIndexes, reconcileCustomers } from "./data-store";
import { getIntegrationConfig } from "./integration-config";
import { getDatabase, hasDatabase } from "./mongodb";
import { haravanSyncState, HARAVAN_MAPPING_VERSION } from "./haravan-sync-state";
import { reportDay } from "./report-filters";
import { haravanDeliveredOn, haravanDeliveryState, haravanShippingFee, type HaravanFulfillmentState } from "./haravan-order-values";
import { isManualReportChannel, isShopeeOrder } from "./order-report-adjustment";
import { readHaravanGiftPromotion } from "./order-gift-split";

type HaravanCustomer = {
  id: number | string;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  default_address?: { phone?: string | null } | null;
  addresses?: { phone?: string | null }[] | null;
  orders_count?: number;
  total_spent?: number | string;
  last_order_date?: string | null;
  birthday?: string | null;
  tags?: string | null;
  created_at?: string;
  updated_at?: string;
};

type HaravanOrder = {
  id: number;
  name?: string;
  order_number?: number;
  created_at?: string;
  updated_at?: string;
  cancelled_at?: string | null;
  financial_status?: string | null;
  total_price?: number | string;
  shipping_lines?: { price?: number | string; title?: string; code?: string }[];
  fulfillment_status?: string | null;
  fulfillments?: HaravanFulfillmentState[];
  total_discounts?: number | string;
  note?: string | null;
  discount_codes?: Parameters<typeof readHaravanGiftPromotion>[1];
  gateway?: string | null;
  source_name?: string | null;
  landing_site_ref?: string | null;
  user_name?: string | null;
  staff_name?: string | null;
  salesperson_name?: string | null;
  user_id?: number | string | null;
  customer?: HaravanCustomer | null;
  billing_address?: { name?: string; phone?: string } | null;
  shipping_address?: { name?: string; phone?: string } | null;
  line_items?: Array<{
    id?: number | string;
    sku?: string | null;
    title?: string;
    name?: string;
    quantity?: number;
    price?: number | string;
    total_discount?: number | string;
  }>;
};

type HaravanUser = {
  id: number | string;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
};

const API = "https://apis.haravan.com/com";

function phoneOf(customer?: HaravanCustomer | null) {
  return String(customer?.phone || customer?.default_address?.phone || "").trim();
}

function customerName(customer?: HaravanCustomer | null) {
  // Haravan stores the Vietnamese given name in first_name and the
  // family/title portion in last_name for this shop.
  return [customer?.last_name, customer?.first_name]
    .filter(Boolean)
    .join(" ")
    .trim();
}

async function fetchHaravanUsers(token: string) {
  try {
    const response = await fetch(`${API}/users.json`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) return [] as HaravanUser[];
    const payload = (await response.json()) as { users?: HaravanUser[] };
    return payload.users || [];
  } catch {
    // The Users API is limited to eligible Haravan plans. Order sync must
    // continue even when the shop cannot read this endpoint.
    return [] as HaravanUser[];
  }
}

async function fetchPages<T>(
  resource: "customers" | "orders",
  token: string,
  updatedAtMin?: string,
  startPage = 1,
) {
  const countUrl = new URL(`${API}/${resource}/count.json`);
  if (resource === "orders") countUrl.searchParams.set("status", "any");
  if (updatedAtMin) countUrl.searchParams.set("updated_at_min", updatedAtMin);
  const countResponse = await fetch(countUrl, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(25_000),
  });
  if (!countResponse.ok)
    throw new Error(`Haravan không thể đếm ${resource} (lỗi ${countResponse.status}).`);
  const countPayload = (await countResponse.json()) as { count?: number };
  const total = Number(countPayload.count || 0);
  const totalPages = Math.ceil(total / 50);
  // Keep each import comfortably below Vercel's function duration limit.
  const lastPage = Math.min(totalPages, startPage + 9);
  const pages = Array.from(
    { length: Math.max(0, lastPage - startPage + 1) },
    (_, index) => startPage + index,
  );
  const fetchPage = async (page: number) => {
    const url = new URL(`${API}/${resource}.json`);
    url.searchParams.set("limit", "50");
    url.searchParams.set("page", String(page));
    url.searchParams.set("order", "updated_at asc");
    if (resource === "orders") url.searchParams.set("status", "any");
    if (updatedAtMin) url.searchParams.set("updated_at_min", updatedAtMin);
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok)
      throw new Error(`Haravan không thể đọc ${resource} (lỗi ${response.status}).`);
    const payload = (await response.json()) as Record<string, T[]>;
    return payload[resource] || [];
  };
  const batches: T[][] = [];
  for (let offset = 0; offset < pages.length; offset += 5)
    batches.push(...(await Promise.all(pages.slice(offset, offset + 5).map(fetchPage))));
  const earlyEnd = batches.findIndex((batch) => batch.length < 50);
  const processedPages = earlyEnd >= 0 ? earlyEnd + 1 : pages.length;
  const done = startPage + processedPages > totalPages || earlyEnd >= 0;
  return {
    rows: batches.slice(0, processedPages).flat(),
    total,
    nextPage: startPage + processedPages,
    done,
  };
}

async function upsertCustomer(
  raw: HaravanCustomer,
  fallback?: { name?: string; phone?: string },
) {
  const db = await getDatabase();
  const haravanId = String(raw.id || "");
  const phone = phoneOf(raw) || String(fallback?.phone || "").trim();
  const phoneNormalized = phone.replace(/\D/g, "");
  const shippingPhones = [...new Set([raw.default_address?.phone, ...(raw.addresses ?? []).map(address => address.phone)]
    .map(value => String(value || "").replace(/\D/g, "")).filter(Boolean))];
  const name = customerName(raw) || fallback?.name || phone || "Khách Haravan";
  const customerCollection = db.collection(collections.customers);
  const byHaravanId = haravanId
    ? await customerCollection.findOne({ haravanId })
    : null;
  const generatedId = haravanId ? `HRV-KH-${haravanId}` : "";
  const byGeneratedId = !byHaravanId && generatedId
    ? await customerCollection.findOne({ id: generatedId })
    : null;
  const byPhone = !byHaravanId && !byGeneratedId && phone
    ? await customerCollection.findOne({
        $and: [
          { $or: [{ haravanId: { $exists: false } }, { haravanId: "" }, { haravanId: null }] },
          { $or: [{ phone }, { phoneNormalized }, { phone: { $regex: `^${phoneNormalized.split("").join("\\D*")}$` } }] },
        ],
      })
    : null;
  const existing = byHaravanId || byGeneratedId || byPhone;
  const match = existing?._id
    ? { _id: existing._id }
    : haravanId
      ? { haravanId }
      : { phone };
  const id = String(existing?.id || generatedId || `HRV-KH-${Date.now()}`);
  const birthDate = raw.birthday?.slice(0, 10) || "";
  const sourceName = fallback ? { $ifNull: ["$haravanSource.name", { $literal: name }] } : { $literal: name };
  const sourcePhone = fallback ? { $ifNull: ["$haravanSource.phone", { $literal: phone }] } : { $literal: phone };
  const insertDefaults = {
    id,
    owner: "Chưa phân công",
    segment: "Chưa xác định",
    orders: Number(raw.orders_count || 0),
    revenue: Number(raw.total_spent || 0),
    lastOrder: raw.last_order_date?.slice(0, 10) || "",
    nextCare: "",
    status: "due",
    healthGoal: "Chưa xác định",
    createdAt: raw.created_at || new Date().toISOString(),
  };
  const initialFields = Object.fromEntries(Object.entries(insertDefaults).map(([field, value]) =>
    [field, { $cond: [{ $eq: [{ $type: "$id" }, "missing"] }, { $literal: value }, `$${field}`] }]));
  await customerCollection.updateOne(
    match,
    [{
      $set: {
        ...initialFields,
        haravanId: { $literal: haravanId },
        haravanSource: {
          name: sourceName,
          phone: sourcePhone,
          birthDate: raw.birthday === undefined ? { $ifNull: ["$haravanSource.birthDate", ""] } : { $literal: birthDate },
        },
        name: { $ifNull: ["$haravanCorrections.name.value", sourceName] },
        phone: sourcePhone,
        ...(!fallback && (raw.addresses !== undefined || raw.default_address !== undefined)
          ? { haravanShippingPhones: Array.isArray(raw.addresses) ? { $literal: shippingPhones } :
            { $setUnion: [{ $ifNull: ["$haravanShippingPhones", []] }, { $literal: shippingPhones }] } } : {}),
        phoneNormalized: fallback ? { $ifNull: ["$phoneNormalized", { $literal: phoneNormalized }] } : { $literal: phoneNormalized },
        birthDate: { $ifNull: ["$haravanCorrections.birthDate.value", birthDate ? { $literal: birthDate } : { $ifNull: ["$birthDate", ""] }] },
        haravanTags: { $literal: raw.tags || "" },
        haravanUpdatedAt: { $literal: raw.updated_at || "" },
        source: "haravan",
        syncedAt: new Date().toISOString(),
      },
    }],
    { upsert: true },
  );
  return { id, owner: String(existing?.owner || "Chưa phân công") };
}

export async function syncHaravanData() {
  if (!hasDatabase()) throw new Error("Cơ sở dữ liệu chưa sẵn sàng.");
  const db = await getDatabase(), owner = randomUUID();
  const locks = db.collection<{ _id: string; owner: string; expiresAt: Date }>(collections.jobLocks);
  try {
    await locks.findOneAndUpdate({ _id: "haravan_commerce_sync", expiresAt: { $lte: new Date() } }, {
      $set: { owner, expiresAt: new Date(Date.now() + 10 * 60_000) },
    }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new Error("Một lượt đồng bộ khách/đơn đang chạy. Vui lòng chờ trước khi thử lại.");
    throw error;
  }
  try { return await syncHaravanDataUnlocked(); }
  finally { await locks.deleteOne({ _id: "haravan_commerce_sync", owner }); }
}

async function syncHaravanDataUnlocked() {
  if (!hasDatabase()) throw new Error("Cơ sở dữ liệu chưa sẵn sàng.");
  const config = await getIntegrationConfig();
  if (!config.haravanAccessToken) throw new Error("Chưa lưu Token Haravan.");
  await ensureIndexes();
  const db = await getDatabase();
  const previous = await db
    .collection(collections.settings)
    .findOne({ id: "haravan_sync" });
  const startedAt = new Date();
  const state = haravanSyncState(previous, startedAt.toISOString());
  const { incremental, updatedAtMin } = state;
  await db.collection(collections.settings).updateOne(
    { id: "haravan_sync" },
    { $set: { status: "running", startedAt: startedAt.toISOString(), complete: false,
      checkpointVersion: 1, cycleMappingVersion: HARAVAN_MAPPING_VERSION,
      cycleStartedAt: state.cycleStartedAt, cycleIncremental: incremental,
      cycleUpdatedAtMin: updatedAtMin || "", customerPage: state.customerPage, orderPage: state.orderPage } },
    { upsert: true },
  );
  try {
    const [customerBatch, orderBatch, haravanUsers] = await Promise.all([
      fetchPages<HaravanCustomer>(
        "customers",
        config.haravanAccessToken,
        updatedAtMin,
        state.customerPage,
      ),
      fetchPages<HaravanOrder>(
        "orders",
        config.haravanAccessToken,
        updatedAtMin,
        state.orderPage,
      ),
      fetchHaravanUsers(config.haravanAccessToken),
    ]);
    const customers = customerBatch.rows;
    const orders = orderBatch.rows;
    const activeUsers = await db.collection(collections.users).find({ active: true }).project({ name: 1, email: 1 }).toArray();
    const userByName = new Map(activeUsers.map((item) => [String(item.name).trim().toLocaleLowerCase("vi"), String(item.name)]));
    const userByEmail = new Map(activeUsers.map((item) => [String(item.email).trim().toLowerCase(), String(item.name)]));
    const haravanUserById = new Map(haravanUsers.map((item) => [String(item.id), item]));
    const customerMap = new Map<string, { id: string; owner: string }>();
    for (let offset = 0; offset < customers.length; offset += 10) {
      const batch = customers.slice(offset, offset + 10);
      const mapped = await Promise.all(
        batch.map(async (customer) => ({
          key: String(customer.id),
          value: await upsertCustomer(customer),
        })),
      );
      mapped.forEach((item) => customerMap.set(item.key, item.value));
    }
    const sortedOrders = orders.sort((a, b) =>
      String(a.created_at || "").localeCompare(String(b.created_at || "")),
    );
    for (let offset = 0; offset < sortedOrders.length; offset += 10) {
      const batch = sortedOrders.slice(offset, offset + 10);
      await Promise.all(batch.map(async (order) => {
      const rawCustomer =
        order.customer || ({ id: `order-${order.id}` } as HaravanCustomer);
      let mapped = rawCustomer.id ? customerMap.get(String(rawCustomer.id)) : undefined;
      if (!mapped) {
        const address = order.shipping_address || order.billing_address;
        mapped = await upsertCustomer(rawCustomer, {
          name: address?.name,
          phone: address?.phone,
        });
        if (rawCustomer.id) customerMap.set(String(rawCustomer.id), mapped);
      }
      const status = order.cancelled_at
        ? "Hủy"
        : ["refunded", "partially_refunded"].includes(order.financial_status || "")
          ? "Trả hàng"
          : "Mua hàng";
      const haravanUser = order.user_id ? haravanUserById.get(String(order.user_id)) : undefined;
      const haravanEmployee = [
        haravanUser ? [haravanUser.last_name, haravanUser.first_name].filter(Boolean).join(" ").trim() : "",
        order.salesperson_name,
        order.staff_name,
        order.user_name,
      ]
        .map((value) => String(value || "").trim()).find(Boolean);
      const matchedEmployee =
        (haravanUser?.email ? userByEmail.get(haravanUser.email.trim().toLowerCase()) : undefined) ||
        (haravanEmployee ? userByName.get(haravanEmployee.toLocaleLowerCase("vi")) : undefined);
      if (!isManualReportChannel(order.source_name || "") && (haravanEmployee || matchedEmployee)) {
        const assignment = await db.collection(collections.customers).updateOne(
          {
            id: mapped.id,
            ownerSource: { $nin: ["manual", "auto-care"] },
            $or: [
              { owner: "Chưa phân công" },
              { ownerSource: "haravan" },
              { ownerSource: { $exists: false } },
            ],
          },
          {
            $set: {
              ...(matchedEmployee ? { owner: matchedEmployee, ownerSource: "haravan" } : {}),
              haravanEmployee: haravanEmployee || matchedEmployee,
              haravanUserId: order.user_id ? String(order.user_id) : "",
            },
          },
        );
        if (matchedEmployee && assignment.modifiedCount) mapped.owner = matchedEmployee;
      }
      // A CRM assignment made after this customer entered the sync batch wins.
      const manualAssignment = await db.collection(collections.customers).findOne(
        { id: mapped.id, ownerSource: { $in: ["manual", "auto-care"] } },
        { projection: { owner: 1 } },
      );
      const document = {
        id: `HRV-DH-${order.id}`,
        haravanId: String(order.id),
        code: order.name || `#${order.order_number || order.id}`,
        customerId: mapped.id,
        ...(order.shipping_address !== undefined || order.billing_address !== undefined ? {
          recipientPhoneKeys: [...new Set([order.shipping_address?.phone, order.billing_address?.phone]
            .map(phone => customerPhoneKey(phone || "")).filter(Boolean))],
        } : {}),
        orderDate: order.created_at ? reportDay(order.created_at) : "",
        ...(order.created_at ? { haravanCreatedAt: order.created_at } : {}),
        channel: order.source_name || "Haravan",
        location: "Haravan",
        customerSource: order.landing_site_ref || "Haravan",
        purchaseType: "Mua mới",
        status,
        products: (order.line_items || []).map((item) => ({
          ...(item.id != null && /^\d+$/.test(String(item.id)) ? { haravanLineId: String(item.id) } : {}),
          sku: item.sku || "",
          name: item.title || item.name || "Sản phẩm",
          quantity: Number(item.quantity || 0),
          unitPrice: Number(item.price || 0),
          discount: Number(item.total_discount || 0),
        })),
        promotion: Number(order.total_discounts || 0) ? "Có giảm giá" : "",
        haravanGiftPromotion: readHaravanGiftPromotion(order.note, order.discount_codes),
        total: Number(order.total_price || 0),
        shippingFee: haravanShippingFee(order.shipping_lines) ?? null,
        shippingCarrier: order.shipping_lines?.map(line => line.title || line.code || "").find(Boolean) || "",
        deliveryState: haravanDeliveryState(order.fulfillment_status, order.fulfillments),
        deliveredOn: haravanDeliveredOn(order.fulfillments),
        owner: isShopeeOrder(order.source_name ?? undefined) ? "Chưa phân công" : manualAssignment?.owner || mapped.owner,
        salesperson: matchedEmployee || haravanEmployee || "Chưa xác định người bán",
        paymentMethod: order.gateway || "",
        haravanUpdatedAt: order.updated_at || "",
        source: "haravan",
        syncedAt: new Date().toISOString(),
      };
      const existingOrder = await db.collection(collections.orders).findOne({
        $or: [
          { haravanId: String(order.id) },
          { code: document.code },
        ],
      });
      if (existingOrder?.id) document.id = String(existingOrder.id);
      await db.collection(collections.orders).updateOne(
        existingOrder?._id
          ? { _id: existingOrder._id }
          : { haravanId: String(order.id) },
        { $set: document },
        { upsert: true },
      );
      if (document.status === "Hủy" || document.status === "Trả hàng" || document.deliveryState === "returned")
        await pauseInvalidOrderCare(db, [document.id]);
      if (document.status === "Mua hàng" && document.deliveryState !== "returned" &&
          document.haravanCreatedAt && Number.isFinite(Date.parse(document.haravanCreatedAt))) {
        const purchasedAt = new Date(document.haravanCreatedAt).toISOString();
        const previousPurchase = await db.collection(collections.orders).findOne({ customerId: mapped.id,
          id: { $ne: document.id }, status: "Mua hàng", deliveryState: { $ne: "returned" },
          orderDate: { $lte: document.orderDate }, $or: [
            { orderDate: { $lt: document.orderDate } }, { haravanCreatedAt: { $lt: purchasedAt } },
          ],
        }, { projection: { _id: 1 } });
        await db.collection(collections.customers).updateOne(
          { id: mapped.id, contactPreferenceAt: { $lt: purchasedAt }, contactRefusalReason: { $in: ["all", "zalo-only"] } },
          { $set: { doNotContact: false, contactReopenedByOrderId: document.id, contactReopenedAt: new Date().toISOString() }, $unset: { contactRefusalReason: "", contactPreferenceAt: "" } },
        );
        const logs = db.collection(collections.careActivities);
        const alreadyLinked = await logs.findOne({ customerId: mapped.id, orderId: document.id, result: "Mua lại" }, { projection: { _id: 1 } });
        if (!alreadyLinked) {
          const candidate = await logs.findOne({
            customerId: mapped.id, occurredAt: { $lt: purchasedAt }, contactStatus: "Liên lạc được",
            $or: [
              { awaitingPurchaseOrder: true, orderId: { $in: ["", null] } },
              { result: { $in: ["Hẹn mua", "Cân nhắc"] }, followUpAt: { $gt: purchasedAt } },
            ],
          }, { sort: { occurredAt: -1, id: 1 } });
          if (candidate) await logs.updateOne({ _id: candidate._id, result: candidate.result, orderId: candidate.orderId ?? null },
            { $set: { orderId: document.id, result: "Mua lại", awaitingPurchaseOrder: false, careContextOrderId: candidate.careContextOrderId || candidate.orderId || "", purchaseLinkedAt: new Date().toISOString() } });
        }
        const careTasks = db.collection(collections.careTasks);
        if (previousPurchase && !await careTasks.findOne({ customerId: mapped.id, purchaseCompletionOrderId: document.id }, { projection: { _id: 1 } }))
          await careTasks.findOneAndUpdate({
          customerId: mapped.id, status: { $in: ["due", "overdue"] }, dueAt: { $gte: purchasedAt },
          createdAt: { $lt: purchasedAt }, source: { $in: ["order-rule", "sku-cycle", "manual"] },
          orderId: { $ne: document.id }, occasion: { $exists: false }, deletedAt: { $exists: false },
        }, { $set: { status: "done", completedAt: purchasedAt, completionNote: "Khách chủ động tái mua", purchaseCompletionOrderId: document.id } },
        { sort: { followUpPriority: -1, dueAt: 1 }, projection: { id: 1 } });
      }
      }));
    }
    const affectedCustomerIds = [...new Set(customerMap.values().map((item) => item.id))];
    for (let offset = 0; offset < affectedCustomerIds.length; offset += 20) {
      await Promise.all(affectedCustomerIds.slice(offset, offset + 20).map(async (customerId) => {
      const customerOrders = await db
        .collection(collections.orders)
        .find({ customerId, status: "Mua hàng" })
        .sort({ orderDate: 1, code: 1 })
        .project({ id: 1 })
        .toArray();
      await Promise.all(
        customerOrders.map((order, index) =>
          db.collection(collections.orders).updateOne(
            { id: order.id },
            { $set: { purchaseType: index === 0 ? "Mua mới" : "Mua lại" } },
          ),
        ),
      );
      }));
    }
    const finishedAt = new Date();
    const result = {
      customers: customers.length,
      orders: orders.length,
      totalCustomers: customerBatch.total,
      totalOrders: orderBatch.total,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      incremental,
      complete: customerBatch.done && orderBatch.done,
    };
    if (result.complete || incremental) await reconcileCustomers();
    await db.collection(collections.settings).updateOne(
      { id: "haravan_sync" },
      {
        $set: {
          ...result,
          status: "success",
          customerPage: result.complete ? 1 : customerBatch.nextPage,
          orderPage: result.complete ? 1 : orderBatch.nextPage,
          ...(result.complete ? { lastSuccessAt: state.cycleStartedAt } : {}),
          mappingVersion: result.complete ? HARAVAN_MAPPING_VERSION : Number(previous?.mappingVersion || 0),
        },
        $unset: { error: "" },
      },
      { upsert: true },
    );
    return result;
  } catch (error) {
    await db.collection(collections.settings).updateOne(
      { id: "haravan_sync" },
      { $set: { status: "failed", error: error instanceof Error ? error.message : "Đồng bộ thất bại", finishedAt: new Date().toISOString() } },
      { upsert: true },
    );
    throw error;
  }
}

export async function getHaravanSyncStatus() {
  if (!hasDatabase()) return null;
  const row = await (await getDatabase())
    .collection(collections.settings)
    .findOne({ id: "haravan_sync" }, { projection: { _id: 0 } });
  if (!row) return null;
  return {
    status: String(row.status || "idle"),
    lastSuccessAt: String(row.lastSuccessAt || ""),
    customers: Number(row.customers || 0),
    orders: Number(row.orders || 0),
    error: String(row.error || ""),
    complete: Boolean(row.complete),
  };
}
