import { careMilestoneLabel } from "@/lib/care-milestone-label";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArrowLeft,
  CalendarPlus,
  CircleDollarSign,
  MapPin,
  MessageSquareText,
  Package,
  Phone,
  ShoppingBag,
  UserRound,
} from "lucide-react";
import { collections, getCustomerProfile, listProductCatalog } from "@/lib/data-store";
import { money } from "@/lib/demo-data";
import { CreateActivityButton } from "@/components/create-activity-button";
import { CopyText } from "@/components/copy-text";
import { UpdateCareResult } from "@/components/update-care-result";
import { CustomerContactPreference } from "@/components/customer-contact-preference";
import { TicketDetailButton } from "@/components/ticket-detail-button";
import { TicketActions } from "@/components/ticket-actions";
import { CreateTicketButton } from "@/components/create-ticket-button";
import { CreateCareButton } from "@/components/create-care-button";
import { CareTaskActions } from "@/components/care-task-actions";
import { StatusPill } from "@/components/status-pill";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll, hasPermission } from "@/lib/session";
import { HaravanCustomerReconciliation } from "@/components/haravan-customer-reconciliation";
import { listUsers } from "@/lib/users";
import { AssignCustomerOwner } from "@/components/assign-customer-owner";
import { formatDateTime } from "@/lib/format-date";
import { CustomerClassificationEditor } from "@/components/customer-classification-editor";
import { Pagination, pageNumber } from "@/components/pagination";
import { CustomerLoyalty } from "@/components/customer-loyalty";
import { RefreshLoyaltyButton } from "@/components/refresh-loyalty-button";
import { OrderReportReconciliation } from "@/components/order-report-reconciliation";
import { customerSkuPreview, stockReportsCollection, type StockReport } from "@/lib/customer-sku-preview";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { reportDay } from "@/lib/report-filters";
import { validDay } from "@/lib/month-range";
import { treatmentAlert } from "@/lib/sku-treatment-plan";
import { writeAudit } from "@/lib/audit";

async function pauseCustomerCare(id: string, form: FormData) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "customers") || !hasPermission(user, "care") || !hasDatabase()) notFound();
  const db = await getDatabase();
  const scope = { id, ...(canSeeAll(user) ? {} : { owner: user.name }) };
  if (!await db.collection(collections.customers).findOne(scope)) notFound();
  const reason = String(form.get("reason") || "").trim();
  const url = `/customers/${encodeURIComponent(id)}`;
  const [orders, unreachable] = await Promise.all([
    db.collection(collections.orders).countDocuments({ customerId: id, status: "Mua hàng", deliveryState: { $nin: ["returned", "not_shipped"] } }),
    db.collection(collections.careActivities).countDocuments({ customerId: id,
      $or: [{ contactStatus: { $in: ["Không nghe máy", "Không phản hồi tin nhắn"] } }, { result: "Không liên lạc được" }] }),
  ]);
  if (reason.length < 3 || reason.length > 500 || orders !== 1 || unreachable < 5) redirect(`${url}?contact=invalid#contact-preference`);
  const result = await db.collection(collections.customers).updateOne(scope, { $set: { carePausedReason: reason } });
  if (!result.matchedCount) notFound();
  const tasks = await db.collection(collections.careTasks).updateMany(
    { customerId: id, status: { $in: ["due", "overdue"] } }, { $set: { status: "paused", pauseReason: reason } },
  );
  await writeAudit(user, "pause", "customer_care", id, null, { reason, tasks: tasks.modifiedCount });
  redirect(`${url}?contact=paused#contact-preference`);
}

async function resumeCustomerCare(id: string, form: FormData) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "customers") || !hasPermission(user, "care") || !hasDatabase()) notFound();
  const reason = String(form.get("reason") || "").trim();
  const url = `/customers/${encodeURIComponent(id)}`;
  if (reason.length < 3 || reason.length > 500) redirect(`${url}?contact=resume-invalid#contact-preference`);
  const customers = (await getDatabase()).collection(collections.customers);
  const previous = await customers.findOneAndUpdate(
    { id, ...(canSeeAll(user) ? {} : { owner: user.name }), carePausedReason: { $type: "string", $ne: "" } },
    { $unset: { carePausedReason: "" }, $set: { careResumedAt: new Date().toISOString() } },
    { returnDocument: "before", projection: { carePausedReason: 1 } },
  );
  if (!previous) notFound();
  await writeAudit(user, "resume", "customer_care", id, { reason: previous.carePausedReason }, { reason });
  redirect(`${url}?contact=resumed#contact-preference`);
}

async function saveContactPreference(id: string, form: FormData) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "customers") || !hasPermission(user, "care") || !hasDatabase()) notFound();
  const db = await getDatabase();
  const customers = db.collection(collections.customers);
  const choice = form.get("contactReason");
  if (choice !== "zalo-only" && choice !== "all" && choice !== "normal") notFound();
  const doNotContact = choice === "all";
  const now = new Date().toISOString();
  const previous = await customers.findOneAndUpdate(
    { id, ...(canSeeAll(user) ? {} : { owner: user.name }) },
    { $set: { doNotContact, contactPreferenceAt: now },
      ...(choice === "normal" ? { $unset: { contactRefusalReason: "" } } : { $set: { doNotContact, contactPreferenceAt: now, contactRefusalReason: choice } }),
    }, { returnDocument: "before", projection: { doNotContact: 1, contactRefusalReason: 1, inactivityArchivedAt: 1, carePausedReason: 1 } },
  );
  if (!previous) notFound();
  const tasks = db.collection(collections.careTasks);
  const pending = { customerId: id, deletedAt: { $exists: false }, status: { $in: ["due", "overdue"] } };
  if (doNotContact) await tasks.updateMany({ customerId: id, deletedAt: { $exists: false }, $or: [
    { status: { $in: ["due", "overdue"] } }, { status: "paused", groupedInto: { $type: "string" } },
  ] }, { $set: { status: "paused", pauseReason: "Khách từ chối liên hệ", contactPreferencePaused: true },
    $unset: { groupedInto: "", groupedPurposes: "" } });
  if (choice === "zalo-only") await tasks.updateMany(pending, { $set: { channel: "Zalo" } });
  if (choice !== "all" && !previous.inactivityArchivedAt && !previous.carePausedReason) await tasks.updateMany({ customerId: id, contactPreferencePaused: true, status: "paused",
    deletedAt: { $exists: false }, dueAt: { $gte: now } }, {
    $set: { status: "due", ...(choice === "zalo-only" ? { channel: "Zalo" } : {}) },
    $unset: { contactPreferencePaused: "", pauseReason: "" },
  });
  await writeAudit(user, "update", "customer_contact_preference", id, previous, { doNotContact, reason: choice });
  redirect(`/customers/${encodeURIComponent(id)}?contact=saved#contact-preference`);
}
import { OrderGiftSplit } from "@/components/order-gift-split";
import { automaticGiftUnits, confirmedGiftUnits, giftSplitGuidance, giftSplitKey, giftSplitSignature, savedGiftSplit, suggestedGiftUnits } from "@/lib/order-gift-split";
import { groupSkuReminderPreview } from "@/lib/sku-usage-cycle";
import { loadSalesChannels, salesChannelLabel } from "@/lib/sales-channel-map";

async function recordRemainingStock(id: string, form: FormData) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "customers") || !hasPermission(user, "care") || !hasDatabase()) notFound();
  const db = await getDatabase();
  const customer = await db.collection(collections.customers).findOne({ id, ...(canSeeAll(user) ? {} : { owner: user.name }) });
  if (!customer) notFound();
  const sku = form.get("sku");
  const value = form.get("remainingDays");
  const url = `/customers/${encodeURIComponent(id)}?tab=orders&cycles=1`;
  if (typeof sku !== "string" || typeof value !== "string" || !/^\d{1,4}$/.test(value) || Number(value) > 3650 ||
      !(await customerSkuPreview(id)).some(row => row.sku === sku && row.hasUsageCycle)) redirect(`${url}&stock=invalid#sku-preview`);
  const recordedAt = new Date();
  await db.collection<StockReport>(stockReportsCollection).insertOne({
    customerId: id, sku, reportedOn: reportDay(recordedAt.toISOString()), remainingDays: Number(value), recordedAt, employee: user.name,
  });
  redirect(`${url}&stock=saved#sku-preview`);
}

const treatmentModes = { revisit: "Hẹn ngày liệu trình mới", switch: "Chuyển đổi liệu trình", issue: "Tạm ngưng để xử lý vấn đề",
  unreachable: "Không liên lạc được", resume: "Tiếp tục chăm sóc" } as const;
const alertColors = { 30: ["#e6f5eb", "#176438"], 60: ["#e5f1ff", "#174f89"], 90: ["#fce8f1", "#872450"],
  120: ["#fce8e7", "#91251d"], 180: ["#f1e7fb", "#622890"] } as const;

async function recordTreatmentException(id: string, form: FormData) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !hasPermission(user, "customers") || !hasPermission(user, "care") || !hasDatabase()) notFound();
  const db = await getDatabase();
  if (!await db.collection(collections.customers).findOne({ id, ...(canSeeAll(user) ? {} : { owner: user.name }) })) notFound();
  const sku = String(form.get("sku") || ""), mode = String(form.get("mode") || "") as keyof typeof treatmentModes;
  const revisitOn = validDay(String(form.get("revisitOn") || ""));
  const replacementSku = String(form.get("replacementSku") || "").trim().toUpperCase();
  const replacementDays = Number(form.get("replacementDays"));
  const rows = await customerSkuPreview(id);
  const now = new Date(), today = reportDay(now.toISOString());
  const url = `/customers/${encodeURIComponent(id)}?tab=orders&cycles=1`;
  if (!Object.hasOwn(treatmentModes, mode) || !rows.some(row => row.sku === sku && row.hasUsageCycle) ||
      (mode === "revisit" && (!revisitOn || revisitOn < today)) ||
      (mode === "switch" && (sku === replacementSku || !Number.isInteger(replacementDays) || replacementDays < 1 || replacementDays > 3650 ||
        !rows.some(row => row.sku === replacementSku && row.hasUsageCycle && !row.exception && !row.held))))
    redirect(`${url}&stock=exception-invalid#sku-preview`);
  await db.collection<StockReport>(stockReportsCollection).insertOne({ customerId: id, sku, reportedOn: today,
    remainingDays: mode === "switch" ? replacementDays : 0, recordedAt: now, employee: user.name, mode,
    ...(mode === "revisit" && revisitOn ? { revisitOn } : {}), ...(mode === "switch" ? { replacementSku } : {}) });
  if (mode === "issue") {
    await db.collection(collections.customers).updateOne(
      { id, carePausedReason: { $in: [null, ""] } }, { $set: { carePausedReason: treatmentModes.issue } },
    );
  } else if (mode === "unreachable") {
    await db.collection(collections.customers).updateOne({ id }, { $set: { careCallSuppressed: true } });
  } else if (mode === "resume") {
    await db.collection(collections.customers).updateOne(
      { id, carePausedReason: treatmentModes.issue }, { $unset: { carePausedReason: "" }, $set: { careResumedAt: now.toISOString() } },
    );
    await db.collection(collections.customers).updateOne({ id }, { $unset: { careCallSuppressed: "" } });
  }
  if (mode === "issue" || mode === "unreachable") {
    await db.collection(collections.careTasks).updateMany(
      { customerId: id, status: { $in: ["due", "overdue"] }, ...(mode === "unreachable" ? { channel: "Gọi điện" } : {}) },
      { $set: { status: "paused", pauseReason: treatmentModes[mode], updatedAt: now.toISOString() }, $unset: { groupedInto: "", groupedPurposes: "" } },
    );
  }
  await writeAudit(user, "update", "sku_treatment", id, null, { sku, mode, revisitOn: mode === "revisit" ? revisitOn : undefined,
    replacementSku: mode === "switch" ? replacementSku : undefined, replacementDays: mode === "switch" ? replacementDays : undefined });
  redirect(`${url}&stock=exception-saved#sku-preview`);
}

export const dynamic = "force-dynamic";
type Tab = "orders" | "reminders" | "care" | "tickets";
export default async function CustomerProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; page?: string; cycles?: string; stock?: string; timeline?: string; contact?: string; ticketStatus?: string; activityChannel?: string }>;
}) {
  const { id } = await params,
    query = await searchParams,
    user = await getCurrentUser();
  if (!hasPermission(user, "customers")) notFound();
  const requested: Tab = query.tab === "reminders" ? "care" : (["orders", "care", "tickets"].includes(query.tab || "") ? query.tab : "orders") as Tab;
  const selected: Tab = requested === "care" && !hasPermission(user, "care") || requested === "tickets" && !hasPermission(user, "tickets") ? "orders" : requested;
  const size = 10;
  const [profile, allUsers, productCatalog] =
    await Promise.all([getCustomerProfile(id, user, { tab: selected, page: pageNumber(query.page), size, ticketStatus: query.ticketStatus, activityChannel: query.activityChannel }), listUsers(), listProductCatalog()]);
  const { customer, activities, orders, tickets, tasks } = profile;
  const orderOptions = "orderOptions" in profile ? profile.orderOptions! : orders;
  if (!customer) notFound();
  const firstHaravanOrder = orderOptions.reduce<(typeof orderOptions)[number] | undefined>((first, order) => {
    if (!order.haravanId || !reportDay(order.orderDate) || order.status !== "Mua hàng" || order.deliveryState === "returned") return first;
    if (!first) return order;
    const dateOrder = reportDay(order.orderDate).localeCompare(reportDay(first.orderDate));
    return dateOrder < 0 || (dateOrder === 0 && order.code.localeCompare(first.code, undefined, { numeric: true }) < 0) ? order : first;
  }, undefined);
  const priorProduct = orderOptions.find(order => order.status === "Mua hàng" && order.products?.some(line => Number(line.unitPrice) > 0))?.products.find(line => Number(line.unitPrice) > 0)?.name;
  const archiveTemplates = customer.inactivityArchivedAt && !customer.doNotContact && !customer.carePausedReason ? [
    { title: "Hỏi thăm sức khỏe", text: `Chào ${customer.name}, Nichiei gửi lời hỏi thăm sức khỏe. Anh/chị dạo này thế nào${priorProduct ? `, và trải nghiệm với ${priorProduct} ra sao` : ""} ạ?` },
    { title: `Ưu đãi tái mua${priorProduct ? ` ${priorProduct}` : ""}`, text: `Chào ${customer.name}, anh/chị có muốn Nichiei gửi thông tin ưu đãi hiện có cho ${priorProduct || "sản phẩm đã mua"} không ạ?` },
    { title: "Gửi cẩm nang và duy trì tương tác", text: `Chào ${customer.name}, nếu anh/chị quan tâm, Nichiei sẵn sàng gửi cẩm nang sử dụng ${priorProduct || "sản phẩm đã mua"} ạ.` },
  ] : [];
  const pinnedNote = "pinnedNote" in profile ? profile.pinnedNote : null;
  const archivedReminders = "archivedReminders" in profile ? profile.archivedReminders ?? [] : [];
  const visibleOrderOptions = orderOptions.filter(order => order.status !== "Hủy" && !["returned", "not_shipped"].includes(order.deliveryState || ""));
  const firstPurchaseDate = orderOptions.filter(order => order.status === "Mua hàng" && order.deliveryState !== "returned")
    .map(order => reportDay(order.orderDate)).filter(Boolean).sort()[0];
  const acquisitionChannel = firstHaravanOrder ? salesChannelLabel(await loadSalesChannels(), firstHaravanOrder.channel) : "";
  const skuSummary = orderOptions.length ? await customerSkuPreview(customer.id) : [];
  const skuPreview = selected === "orders" && query.cycles === "1" ? skuSummary : null;
  const nextDepletion = skuSummary.filter(row => row.cycle && !row.exception)
    .sort((a, b) => a.cycle!.endsOn.localeCompare(b.cycle!.endsOn))[0];
  const today = reportDay(new Date().toISOString());
  const groupedReminders = groupSkuReminderPreview((skuPreview ?? []).flatMap(row => {
    const reminder = row.steps.find(step => step.step === "B3");
    return !customer.doNotContact && !customer.carePausedReason && !row.held && !row.exception && row.cycle && reminder && reminder.day >= today
      ? [{ sku: row.sku, endsOn: row.cycle.endsOn, remindOn: reminder.day }] : [];
  })).filter(group => group.skus.length > 1);
  const employees = allUsers
    .filter((item) => item.active)
    .map((item) => ({ id: item.id, name: item.name }));
  const counts = "counts" in profile ? profile.counts! : { orders: orders.length, reminders: tasks.length, care: activities.length, tickets: tickets.length };
  const page = "page" in profile ? profile.page! : Math.min(pageNumber(query.page), Math.max(1, Math.ceil(counts[selected] / size)));
  const tabs: Array<[Tab, string, number]> = [
    ["orders", "Lịch sử bán hàng", counts.orders],
    ["care", "Lịch sử & Nhắc chăm sóc", counts.reminders],
    ["tickets", "Phiếu yêu cầu", counts.tickets],
  ];
  return (
    <>
      <div className="profile-back">
        <Link href="/customers">
          <ArrowLeft size={16} />
          Quay lại danh sách khách hàng
        </Link>
      </div>
      <div className="profile-toolbar">
      <nav className="customer-tabs" aria-label="Hồ sơ khách hàng">
        {tabs.filter(([key]) => key === "orders" || (key === "care" && hasPermission(user, "care")) || (key === "tickets" && hasPermission(user, "tickets"))).map(([key, label, count]) => (
          <Link
            key={key}
            href={`/customers/${id}?tab=${key}`}
            className={selected === key ? "active" : ""}
          >
            {label}
            <b>{count}</b>
          </Link>
        ))}
      </nav>
        <div className="profile-actions">
          {user && ["admin", "super_admin"].includes(user.role) && (
            <AssignCustomerOwner
              customerId={customer.id}
              owner={customer.owner}
              employees={employees}
            />
          )}
          {hasPermission(user, "tickets") && <CreateTicketButton
            customers={[customer]}
            employees={employees}
            customerId={customer.id}
            orders={orderOptions}
            products={productCatalog}
          />}
          {hasPermission(user, "care") && <CreateActivityButton products={productCatalog} customerId={customer.id} customer={customer} employees={canSeeAll(user) ? employees.map(employee => employee.name) : [user!.name]} orders={orderOptions}
            archivedTemplates={archiveTemplates.map(item => item.title)} zaloOnly={customer.contactRefusalReason === "zalo-only"} />}
        </div>
      </div>
      <div className="profile-tab-layout">
        <main>
      {selected === "orders" && <section id="sku-preview" className="panel list-panel">
        <div className="panel-head"><div><h2>Dự kiến dùng hết theo sản phẩm</h2>
          {nextDepletion?.cycle && <p>{nextDepletion.name} ({nextDepletion.sku}) · {formatDateTime(nextDepletion.cycle.endsOn)}</p>}</div>
          {skuPreview === null && <Link className="secondary-button" href={`?tab=orders&cycles=1#sku-preview`}>Xem dự kiến</Link>}
          {skuPreview !== null && <Link className="secondary-button" href={`?tab=orders&page=${page}#sku-preview`}>Thu gọn</Link>}
        </div>
        {skuPreview !== null && <>
          {groupedReminders.length > 0 && <div className="panel-head">
            <div><h3>Lịch nhắc mua gộp dự kiến</h3>
              <ul>{groupedReminders.map(group => <li key={group.firstEnd}>{formatDateTime(group.day)} · {group.skus.join(", ")}</li>)}</ul>
            </div>
          </div>}
          {query.stock === "saved" && <p role="status">Đã lưu số ngày khách báo còn dùng. Lịch tự động sẽ cập nhật ở lượt chạy tiếp theo.</p>}
          {query.stock === "invalid" && <p role="alert">Chọn sản phẩm đã có chu kỳ sử dụng và nhập số ngày còn dùng từ 0 đến 3.650.</p>}
          {query.stock === "exception-saved" && <p role="status">Đã lưu tình trạng liệu trình. Lịch sẽ cập nhật ở lượt chạy tiếp theo.</p>}
          {query.stock === "exception-invalid" && <p role="alert">Kiểm tra ngày hẹn. Khi đổi liệu trình, chọn sản phẩm khác đã mua, đang được theo dõi và nhập 1–3.650 ngày sử dụng.</p>}
          <p className="panel-head">Đơn theo kịch bản mới tính từ ngày đặt. POS, Ahamove và đơn vận chuyển Khác dùng ngày đặt, các đơn còn lại cộng thêm 3 ngày.</p>
          <div className="table-wrap"><table>
            <thead><tr><th>Sản phẩm</th><th>SKU</th><th>Số đơn</th><th>Mua gần nhất</th><th>Dự kiến hết</th><th>Dự kiến nhắc</th><th>Khách báo còn dùng</th></tr></thead>
            <tbody>{skuPreview.map(row => {
              const alert = !row.exception && !row.held && !customer.doNotContact && !customer.carePausedReason && row.cycle ? treatmentAlert(row.cycle.endsOn, today) : undefined;
              return <tr key={row.sku}><td>{row.name}</td><td>{row.sku}</td><td>{row.count}</td>
              <td>{row.last}</td><td>{row.cycle?.endsOn ?? "Chưa cấu hình SKU"}{alert && <p><span style={{ backgroundColor: alertColors[alert][0], color: alertColors[alert][1], padding: "2px 6px" }}>Quá {alert} ngày</span></p>}</td><td>
                {customer.carePausedReason ? "Đã ngưng chăm sóc" : customer.doNotContact ? "Tạm dừng vì khách không muốn được liên hệ" : row.exception?.mode ? `${treatmentModes[row.exception.mode]}${row.exception.revisitOn ? ` · ${row.exception.revisitOn}` : ""}${row.exception.replacementSku ? ` · ${row.exception.replacementSku}` : ""}` : row.steps.length ? <details><summary>{row.held ? "Tạm dừng nhắc mua" : row.steps.find(step => step.step === "B3")?.day} · Xem lịch dự kiến</summary>
                  <ul>{row.steps.map(step => <li key={step.step}>{step.step} · {step.day} · {step.channel} · {step.purpose}
                    {row.held && ["B3", "B4", "B5"].includes(step.step) && " · Tạm dừng"}</li>)}</ul>
                </details> : "—"}
              </td>
              <td>{row.stockReport && <p>{row.stockReport.remainingDays} ngày · {row.stockReport.reportedOn} · {row.stockReport.employee}</p>}
                {row.hasUsageCycle && hasPermission(user, "care") && !user?.mustChangePassword && <form action={recordRemainingStock.bind(null, id)}>
                  <input type="hidden" name="sku" value={row.sku} />
                  <label>Số ngày <input aria-label={`Số ngày còn dùng của ${row.sku}`} name="remainingDays" type="number" min="0" max="3650" required /></label>
                  <button className="secondary-button">Lưu</button>
                </form>}
                {row.hasUsageCycle && hasPermission(user, "care") && !user?.mustChangePassword && <details>
                  <summary>Điều chỉnh tình trạng</summary>
                  <form action={recordTreatmentException.bind(null, id)}>
                    <input type="hidden" name="sku" value={row.sku} />
                    <label>Tình trạng <select name="mode" defaultValue={row.exception?.mode || "resume"}>{Object.entries(treatmentModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                    <label>Ngày khách hẹn <input type="date" name="revisitOn" min={today} defaultValue={row.exception?.revisitOn} /></label>
                    <label>Sản phẩm thay thế <select name="replacementSku" defaultValue={row.exception?.replacementSku || ""}><option value="">Chọn sản phẩm</option>{skuPreview.filter(item => item.sku !== row.sku && item.hasUsageCycle).map(item => <option key={item.sku} value={item.sku}>{item.sku} · {item.name}</option>)}</select></label>
                    <label>Số ngày dùng sản phẩm thay thế <input name="replacementDays" type="number" min={1} max={3650} /></label>
                    <button className="secondary-button">Lưu tình trạng</button>
                  </form>
                </details>}</td></tr>; })}
              {!skuPreview.length && <tr><td colSpan={7}>Chưa tìm thấy sản phẩm có SKU trong lịch sử mua.</td></tr>}
            </tbody>
          </table></div>
        </>}
      </section>}

          {selected === "orders" && (
            <section className="panel profile-panel">
              <div className="panel-head">
                <div>
                  <h2>Lịch sử bán hàng</h2>
                  <p>
                    Chọn một đơn để tạo lịch hoặc phiếu yêu cầu với thông tin
                    điền sẵn.
                  </p>
                </div>
              </div>
              <div className="order-list">
                {orders.map((order) => (
                  <article key={order.id} id={`order-${order.id}`}>
                    <div className="order-head">
                      <div>
                        <strong>{order.code}</strong>
                        <span>
                          {order.orderDate} · {order.channel} · {order.location}
                        </span>
                      </div>
                      <div>
                        <span className={`segment purchase-badge ${order.purchaseType === "Mua lại" ? "purchase-repeat" : "purchase-first"}`}>{order.purchaseType}</span>
                        <strong>{money.format(order.total)}</strong>
                      </div>
                    </div>
                    <div className="order-products">
                      {order.products.map((product, index) => (
                        <div key={`${order.id}-${index}`}>
                          <div>
                            <b>{product.name}</b>
                            <small>Mã sản phẩm: {product.sku}</small>
                            {order.haravanId && canSeeAll(user) && !user?.mustChangePassword && <OrderGiftSplit
                              id={order.id} index={index} quantity={product.quantity} signature={giftSplitSignature(product)}
                              lineKey={giftSplitKey(product, index)} needsReview={Boolean(savedGiftSplit(order, index))}
                              guidance={giftSplitGuidance(order, index)}
                              automatic={automaticGiftUnits(order, index)}
                              confirmed={confirmedGiftUnits(order, index)} suggested={suggestedGiftUnits(product)} />}
                          </div>
                          <span>
                            {product.quantity} ×{" "}
                            {money.format(product.unitPrice)}
                          </span>
                        </div>
                      ))}
                    </div>
                    {order.promotion && (
                      <p>
                        <b>Khuyến mãi:</b> {order.promotion}
                        {order.gift && ` · Quà tặng: ${order.gift}`}
                      </p>
                    )}
                    {order.haravanId && (
                      <p>
                        <strong>Phụ trách chính</strong>{" · "}
                        {order.reportAdjustment?.owner || order.owner || "Chưa phân công"}
                        {order.reportAdjustment?.shares?.length ? (
                          <>
                            {" · "}<strong>Chia doanh số</strong>{" · "}
                            {order.reportAdjustment.shares.map(({ employee, percent }) => `${employee} ${percent}%`).join(", ")}
                          </>
                        ) : null}
                      </p>
                    )}
                    <footer className="order-quick-actions">
                      {order.haravanId && user && canSeeAll(user) && !user.mustChangePassword && (
                        <OrderReportReconciliation
                          id={order.id}
                          code={order.code}
                          date={order.orderDate}
                          status={order.status}
                          owner={order.owner}
                          channel={order.channel}
                          adjustment={order.reportAdjustment}
                          buttonLabel="Phân công và chia doanh số"
                        />
                      )}
                      <CreateCareButton
                        customers={[customer]}
                        employees={employees}
                        customerId={customer.id}
                        order={{
                          id: order.id,
                          code: order.code,
                          orderDate: order.orderDate,
                          customerId: order.customerId,
                          products: order.products,
                        }}
                        compact
                      />
                      <CreateTicketButton
                        customers={[customer]}
                        employees={employees}
                        customerId={customer.id}
                        orderCode={order.code}
                        orders={[order]}
                        products={productCatalog}
                        compact
                      />
                    </footer>
                  </article>
                ))}
                {!orders.length && <p className="no-data">Chưa có đơn hàng.</p>}
              </div>
            </section>
          )}
          {selected === "care" && (
            <section className="panel profile-panel">
              <div className="panel-head">
                <div>
                  <h2>Lịch nhắc chăm sóc</h2>
                  <p>Hiển thị một lịch cần xử lý. Mốc tiếp theo sẽ hiện khi lịch này hoàn thành hoặc đã qua ngày hẹn.</p>
                </div>
                <CreateCareButton
                  customers={[customer]}
                  employees={employees}
                  customerId={customer.id}
                  orders={orderOptions}
                />
              </div>
              <div className="profile-reminders">
                {tasks.map((task) => (
                  <article key={task.id} className="profile-current-reminder">
                    <div>
                      <StatusPill status={task.status} />
                      <h3>{task.title || task.purpose}</h3>
                      {careMilestoneLabel(task) && <p>{careMilestoneLabel(task)}</p>}
                      {task.title && <p>{task.purpose}</p>}
                      <p>
                        {new Date(task.dueAt).toLocaleString("vi-VN", {
                          timeZone: "Asia/Bangkok",
                        })}{" "}
                        · {task.channel} · {task.owner}
                        {task.orderId && <> · <Link href={`?tab=orders&page=${Math.max(1, Math.floor(visibleOrderOptions.findIndex(order => order.id === task.orderId) / size) + 1)}#order-${encodeURIComponent(task.orderId)}`}>
                          {orderOptions.find(order => order.id === task.orderId)?.code || task.orderId}
                        </Link></>}
                      </p>
                    </div>
                    <CareTaskActions task={task} employees={employees} />
                  </article>
                ))}
                {!tasks.length && (
                  <p className="no-data">Chưa có lịch nhắc chăm sóc.</p>
                )}
              </div>
            </section>
          )}
          {selected === "care" && (
            <section className="panel profile-panel">
              <div className="panel-head">
                <div>
                  <h2>Lịch sử chăm sóc</h2>
                  <div className="filter-chips">{[["", "Tất cả"], ["call", "Cuộc gọi"], ["message", "Tin nhắn Zalo/Facebook"], ["note", "Ghi chú"]].map(([value, label]) =>
                    <Link key={value} className={`chip ${(query.activityChannel || "") === value ? "active" : ""}`} href={`?tab=care&activityChannel=${value}`}>{label}</Link>)}</div>
                </div>
                <CreateActivityButton products={productCatalog}
                  customerId={customer.id}
                  orders={orderOptions} customer={customer} employees={canSeeAll(user) ? employees.map(employee => employee.name) : [user!.name]} archivedTemplates={archiveTemplates.map(item => item.title)}
                  zaloOnly={customer.contactRefusalReason === "zalo-only"}
                />
              </div>
              {pinnedNote?.note && <div className="panel-head"><div><h3>Ghi chú đã ghim</h3><p>{pinnedNote.note}</p>
                <small>{pinnedNote.employee} · {formatDateTime(pinnedNote.pinnedAt || "")}</small></div>
                {(canSeeAll(user) || pinnedNote.employee === user?.name) && <UpdateCareResult activity={pinnedNote} orders={orderOptions} pinOnly />}
              </div>}
              {archivedReminders.map(task => <p key={task.id} className="report-formula">
                {task.purpose} · {formatDateTime(task.dueAt)} · {task.completionNote || task.pauseReason}
                {task.purchaseCompletionOrderId && ` · ${orderOptions.find(order => order.id === task.purchaseCompletionOrderId)?.code || task.purchaseCompletionOrderId}`}
              </p>)}
              <div className="timeline">
                {activities.map((activity) => (
                  <article key={activity.id}>
                    <div className="timeline-marker">
                      <MessageSquareText size={15} />
                    </div>
                    <div className="timeline-card">
                      <header>
                        <div>
                          <strong>
                            Lần {activity.careAttempt || "—"} ·{" "}
                            {activity.purpose}{!activity.taskId && " · Chăm ngoài lịch"}
                          </strong>
                          <span>
                            {new Date(activity.occurredAt).toLocaleString(
                              "vi-VN",
                              { timeZone: "Asia/Bangkok" },
                            )}
                            {activity.orderId ? ` · Đơn ${orderOptions.find(order => order.id === activity.orderId)?.code || activity.orderId}` : activity.awaitingPurchaseOrder ? " · Chờ gắn đơn" : ""}
                          </span>
                        </div>
                        <i>{activity.channel}</i>
                      </header>
                      <p>
                        <b>Kết quả:</b> {activity.result} · <b>Liên lạc:</b>{" "}
                        {activity.contactStatus}
                      </p>
                      {(activity.usageStatus || activity.customerFeedback) && <p>{activity.usageStatus}{activity.usageStatus && activity.customerFeedback ? " · " : ""}
                        {activity.customerFeedback === "adverse" ? "Dị ứng / Phản ứng phụ" : activity.customerFeedback}</p>}
                      {activity.linkedTicketId && <Link href="?tab=tickets">Phiếu {activity.linkedTicketId}</Link>}
                      {activity.note && (
                        <blockquote>{activity.note}</blockquote>
                      )}
                      <footer>
                        <span>Nhân viên: {activity.employee}</span>
                        {activity.followUpAt && <span>Đã dời lịch đến {formatDateTime(activity.followUpAt)}</span>}
                        {hasPermission(user, "care") && (canSeeAll(user) || activity.employee === user?.name) &&
                          <UpdateCareResult activity={activity} orders={orderOptions} />}
                        {activity.satisfaction && (
                          <span>
                            Hài lòng: {"★".repeat(activity.satisfaction)}
                            {"☆".repeat(5 - activity.satisfaction)}
                          </span>
                        )}
                        {activity.adverseReaction && (
                          <span className="danger-text">
                            Có phản ứng bất thường
                          </span>
                        )}
                      </footer>
                    </div>
                  </article>
                ))}
                {!activities.length && (
                  <p className="no-data">Chưa có lịch sử chăm sóc.</p>
                )}
              </div>
            </section>
          )}
          {selected === "tickets" && (
            <section className="panel ticket-card">
              <div className="panel-head">
                <div>
                  <h2>Phiếu yêu cầu</h2>
                  <div className="filter-chips">{[["", "Tất cả"], ["open", "Đang xử lý"], ["closed", "Đã đóng"]].map(([value, label]) =>
                    <Link key={value} className={`chip ${(query.ticketStatus || "") === value ? "active" : ""}`} href={`?tab=tickets&ticketStatus=${value}`}>{label}</Link>)}</div>
                </div>
                <CreateTicketButton
                  customers={[customer]}
                  employees={employees}
                  customerId={customer.id}
                  orders={orderOptions}
                  products={productCatalog}
                />
              </div>
              {tickets.map((ticket) => (
                <article key={ticket.id}>
                  <div>
                    {hasPermission(user, "tickets") ? <TicketDetailButton ticket={ticket} phone={customer.contactPhone || customer.phone} /> : <strong>{ticket.id}</strong>}
                    <CopyText value={ticket.id} />
                    <span
                      className={`priority ${ticket.priority === "Khẩn cấp" ? "urgent" : ""}`}
                    >
                      {ticket.priority}
                    </span>
                  </div>
                  <h3>{ticket.title}</h3><p>{ticket.description}</p>
                  <footer>
                    {ticket.status === "Mới" ? "Chờ duyệt" : ticket.status === "Chờ khách" ? "Chờ khách phản hồi" : ticket.status} · {ticket.owner} · {formatDateTime(ticket.createdAt)}
                    <p>{ticket.approvedResolution || ticket.resolution}</p>
                    {hasPermission(user, "tickets") && <TicketActions id={ticket.id} status={ticket.status} approvedResolution={ticket.approvedResolution} />}
                  </footer>
                </article>
              ))}
              {!tickets.length && (
                <p className="no-data">Chưa có phiếu yêu cầu.</p>
              )}
            </section>
          )}
          <Pagination page={page} size={size} total={"filteredTotal" in profile ? profile.filteredTotal ?? counts[selected] : counts[selected]} pathname={`/customers/${id}`} params={{ tab: selected, ticketStatus: query.ticketStatus, activityChannel: query.activityChannel }} />
        </main>
        <aside className="profile-side">
        <div className="profile-identity">
          <span>
            {customer.name
              .split(" ")
              .slice(-2)
              .map((x) => x[0])
              .join("")}
          </span>
          <div>
            <div className="profile-title">
              <h1>{customer.name}</h1>
              <i>{customer.carePausedReason || customer.doNotContact ? "Ngưng sử dụng" :
                customer.inactivityArchivedAt ? "Lưu trữ trên 180 ngày" :
                skuSummary.some(row => row.exception?.mode === "issue" || row.held) ? "Theo dõi đặc biệt" : "Đang chăm sóc"}</i>
              {customer.rfmGroup && <i>RFM · {customer.rfmGroup}</i>}
            </div>
            <CustomerLoyalty customer={customer} />
            <RefreshLoyaltyButton id={customer.id} />
            <p>
              {customer.id} · <Phone size={13} />
              {customer.contactPhone || customer.phone} · Phụ trách: <strong>{customer.owner}</strong>
            </p>
          </div>
        </div>
      <p><strong>{customer.acquisitionSource ? "Nguồn khách đã ghi nhận" : "Nguồn khách theo đơn Haravan đầu tiên ghi nhận"}</strong>{" · "}
        {customer.acquisitionSource || (firstHaravanOrder ? `${acquisitionChannel} · ${firstHaravanOrder.code} · ${formatDateTime(firstHaravanOrder.orderDate)}` : "Chưa có dữ liệu")}
      </p>
      <section className="profile-stats">
        <article>
          <ShoppingBag />
          <div>
            <span>Đơn hàng</span>
            <strong>{customer.orders}</strong>
          </div>
        </article>
        <article>
          <CircleDollarSign />
          <div>
            <span>Doanh thu tích lũy</span>
            <strong>{money.format(customer.revenue)}</strong>
          </div>
        </article>
        <article>
          <Package />
          <div>
            <span>Đơn gần nhất</span>
            <strong>{customer.lastOrder}</strong>
          </div>
        </article>
        <article><ShoppingBag /><div><span>Đơn đầu tiên</span><strong>{firstPurchaseDate || "—"}</strong></div></article>
        <article className="profile-next-care">
          <CalendarPlus />
          <div>
            <span>Kỳ chăm sóc tiếp theo</span>
            <strong>{customer.doNotContact ? "Không có (Khách từ chối liên hệ)" : customer.carePausedReason ? "Không có" :
                customer.contactRefusalReason === "zalo-only" ? `Chỉ gửi tin nhắn nhắc qua Zalo${tasks[0]?.dueAt ? ` · ${formatDateTime(tasks[0].dueAt)}` : ""}` :
                customer.inactivityArchivedAt ? "Gửi tin nhắn định kỳ qua Zalo" : tasks[0]?.dueAt ? formatDateTime(tasks[0].dueAt) : "Chưa có lịch"}</strong>
          </div>
        </article>
      </section>
      <section id="contact-preference" className="panel list-panel">
        <div className="panel-head customer-contact-settings">
          <div><h2>Tùy chọn liên hệ</h2>
            {customer.doNotContact && <p>Khách không muốn được liên hệ.</p>}
            {query.contact === "saved" && <p role="status">Đã lưu tùy chọn liên hệ.</p>}
            {customer.carePausedReason && <p>Đã ngưng chăm sóc · {customer.carePausedReason}</p>}
            {query.contact === "invalid" && <p role="alert">Cần đúng 1 đơn mua, ít nhất 5 lượt không liên lạc được và lý do từ 3 đến 500 ký tự.</p>}
            {query.contact === "resumed" && <p role="status">Đã tiếp tục chăm sóc. Lịch đã ngưng vẫn được lưu trong hồ sơ.</p>}
            {query.contact === "resume-invalid" && <p role="alert">Nhập lý do tiếp tục chăm sóc từ 3 đến 500 ký tự.</p>}
          </div>
          {hasPermission(user, "care") && !user?.mustChangePassword && <form action={saveContactPreference.bind(null, id)}>
            <CustomerContactPreference reason={customer.contactRefusalReason || (customer.doNotContact ? "all" : undefined)} />
          </form>}
          {!customer.carePausedReason && customer.orders === 1 && hasPermission(user, "care") && !user?.mustChangePassword &&
            <form action={pauseCustomerCare.bind(null, id)}>
              <label>Lý do ngưng chăm sóc <input name="reason" required minLength={3} maxLength={500} /></label>
              <button className="secondary-button">Ngưng chăm sóc</button>
            </form>}
          {customer.carePausedReason && hasPermission(user, "care") && !user?.mustChangePassword &&
            <form action={resumeCustomerCare.bind(null, id)}>
              <label>Lý do tiếp tục chăm sóc <input name="reason" required minLength={3} maxLength={500} /></label>
              <button className="secondary-button">Tiếp tục chăm sóc</button>
            </form>}
        </div>
      </section>

          {archiveTemplates.length > 0 && hasPermission(user, "care") && <section className="panel info-card"><h2>Gửi tin nhắn định kỳ qua Zalo</h2>
            <p>Nhân viên tự nhắn qua Zalo và ghi nhận mẫu đã gửi.</p>
            {archiveTemplates.map((item, index) => <details key={item.title}>
              <summary>Mẫu {index + 1} · {item.title}</summary><p>{item.text}</p><CopyText value={item.text} />
            </details>)}
          </section>}
          <section className="panel info-card">
            <div className="panel-head">
              <h2>Thông tin khách hàng</h2>
              <CustomerClassificationEditor id={customer.id} segment={customer.segment} healthGoal={customer.healthGoal} advisoryNote={customer.advisoryNote} />
            </div>
            {customer.haravanId && canSeeAll(user) && <HaravanCustomerReconciliation id={customer.id} source={customer.haravanSource}
              corrections={customer.haravanCorrections} current={{ name: customer.name, phone: customer.contactPhone || customer.phone, birthDate: customer.birthDate || "" }} />}
            <dl>
              {customer.advisoryNote && <div>
                <dt>Lưu ý tư vấn</dt>
                <dd style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{customer.advisoryNote}</dd>
                {customer.advisoryNoteAt && <dd><small>{customer.advisoryNoteBy} · {new Date(customer.advisoryNoteAt).toLocaleString("vi-VN", { timeZone: "Asia/Bangkok" })}</small></dd>}
              </div>}
              <div>
                <dt>
                  <UserRound />
                  Phân nhóm
                </dt>
                <dd>{customer.segment}</dd>
              </div>
              <div>
                <dt>
                  <MapPin />
                  Mục tiêu sức khỏe
                </dt>
                <dd>{customer.healthGoal}</dd>
              </div>
              <div>
                <dt>
                  <Phone />
                  Điện thoại
                </dt>
                <dd>{customer.contactPhone || customer.phone} {(customer.contactPhone || customer.phone) && <CopyText value={customer.contactPhone || customer.phone} />}</dd>
              </div>

            </dl>
          </section>
        </aside>
      </div>
    </>
  );
}
