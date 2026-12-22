"use client";
import { MessageSquarePlus } from "lucide-react";
import { FormEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CreateTicketButton } from "./create-ticket-button";
import { Modal } from "./modal";
import type { Customer, ProductOption, SalesOrder } from "@/lib/types";
import { healthGoals } from "@/lib/customer-options";
import { useCustomerOrders, type FormOrder } from "./use-customer-orders";
import type { CareOptions } from "@/lib/care-options";
import { noPurchaseReasons, validateCareOutcome } from "@/lib/care-outcome";

export function CreateActivityButton({
  customerId,
  orders,
  task,
  employees,
  products,
  inline = false,
  complete = false,
  customer,
  archivedTemplates,
  zaloOnly = false,
}: {
  customerId: string;
  orders: SalesOrder[];
  task?: { id: string; orderId?: string; channel: string; purpose: string; owner: string; status: string };
  employees?: string[];
  products?: ProductOption[];
  inline?: boolean;
  complete?: boolean;
  customer?: Pick<Customer, "id" | "name" | "phone" | "owner">;
  archivedTemplates?: string[];
  zaloOnly?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  const [reactionDraft, setReactionDraft] = useState<{ note: string; orderCode?: string; health: boolean; complaintTitle?: string; sku?: string } | null>(null);
  const healthTicket = useRef("");
  const complaintNote = useRef("");
  const formRef = useRef<HTMLFormElement>(null);
  const [contact, setContact] = useState("Liên lạc được");
  const [relatedOrderId, setRelatedOrderId] = useState(task?.orderId || "");
  const [usageStatus, setUsageStatus] = useState("");
  const [feedback, setFeedback] = useState("");
  const [interactionTab, setInteractionTab] = useState<"feedback" | "complaint">("feedback");
  const [followUp, setFollowUp] = useState("");
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  const [result, setResult] = useState("Chưa mua");
  const [otherReason, setOtherReason] = useState(false);
  const requestId = useRef("");
  const [taskOptions, setTaskOptions] = useState<{ id: string; purpose: string; dueAt: string }[]>([]);
  const [careOptions, setCareOptions] = useState<CareOptions>({});
  const [optionsLoading, setOptionsLoading] = useState(false);
  const availableReasons = [...new Set([...noPurchaseReasons, ...(careOptions.noPurchaseReason ?? [])])];
  const extraOptions = (key: keyof CareOptions) => careOptions[key]?.map(value => <option key={value}>{value}</option>);
  const [taskLookup, setTaskLookup] = useState(false);
  const pendingCompletion = useRef("");
  const orderData = useCustomerOrders(orders, customerId, "care", Boolean(task && open));
  const availableOrders = orderData.orders as (FormOrder & { channel?: string })[];
  const relatedOrder = availableOrders.find(item => item.id === relatedOrderId);
  const reactionProducts = [...new Map((relatedOrder?.products || []).filter(item => item.sku?.trim())
    .map(item => [item.sku, item])).values()];
  async function openForm() {
    requestId.current = crypto.randomUUID();
    pendingCompletion.current = "";
    healthTicket.current = "";
    complaintNote.current = "";
    setContact("Liên lạc được");
    setFollowUp("");
    setFeedback("");
    setUsageStatus("");
    setInteractionTab("feedback");
    setTaskOptions([]);
    setRelatedOrderId(task?.orderId || "");
    setSaved(false);
    setResult("Chưa mua");
    setOtherReason(false);
    setError("");
    setOpen(true);
    setOptionsLoading(true);
    try {
      const response = await fetch("/api/care/options", { cache: "no-store" });
      setCareOptions(response.ok ? (await response.json()).options : {});
    } catch { setCareOptions({}); }
    finally { setOptionsLoading(false); }
    if (task) return;
    setTaskLookup(true);
    try {
      const response = await fetch(`/api/activities?customerId=${encodeURIComponent(customerId)}`);
      if (!response.ok) throw new Error();
      setTaskOptions((await response.json()).tasks);
    } catch {
      setError("Chưa tải được nhiệm vụ. Bạn có thể lưu nhật ký chăm ngoài lịch.");
    } finally { setTaskLookup(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || (!saved && (orderData.loading || orderData.error || taskLookup || optionsLoading))) return;
    const form = new FormData(event.currentTarget);
    const adverse = feedback === "adverse";
    const reasons = [...new Set([
      ...form.getAll("noPurchaseReason"), ...(adverse && result === "Chưa mua" ? ["Phản ứng không mong muốn"] : []),
    ])].join("; ");
    const outcomeError = saved ? "" : validateCareOutcome(form.get("result"), reasons, form.get("note"), availableReasons);
    if (outcomeError) { setError(outcomeError); return; }
    const order = availableOrders.find(item => item.id === form.get("orderId"));
    if (!saved && (adverse || interactionTab === "complaint" || result === "Yêu cầu đổi trả") && !healthTicket.current) {
      const note = String(form.get("note") || "").trim();
      if (adverse && !note) { setError("Nhập ghi chú chi tiết về phản ứng phụ."); return; }
      if (!customer) { setError("Mở hồ sơ khách để tạo phiếu kèm nhật ký."); return; }
      const sku = String(form.get("reactionSku") || "").trim();
      if (adverse && (!sku || (reactionProducts.length > 0 && !reactionProducts.some(item => item.sku.trim() === sku)))) {
        setError("Chọn sản phẩm khách phản ánh trước khi tạo phiếu.");
        return;
      }
      setReactionDraft({ note, orderCode: order?.code, health: adverse, sku, complaintTitle: String(form.get("complaintType") || result) });
      return;
    }
    const completionId = saved ? pendingCompletion.current : form.get("stopUsing") === "on" ? "" : task
      ? (!adverse && !followUp && task.status !== "done" && (inline || complete || result === "Mua lại" || form.get("completeTask") === "on") ? task.id : "") : String(form.get("selectedTask") || "");
    const linkedTaskId = task?.id || completionId;
    setLoading(true);
    setError("");
    const body = {
      customerId,
      requestId: requestId.current,
      ...Object.fromEntries(form.entries()),
      ...(result === "Mua lại" ? { orderId: String(form.get("purchaseOrderId") || ""), careContextOrderId: order?.id || "" } : {}),
      noPurchaseReason: reasons,
      ...(complaintNote.current ? { note: complaintNote.current } : {}),
      ...(linkedTaskId ? { taskId: linkedTaskId, requestId: requestId.current } : {}),
      purchaseChannel: order?.channel || form.get("purchaseChannel"),
      adverseReaction: adverse,
      customerFeedback: feedback,
      interactionTab,
      healthTicketId: healthTicket.current || undefined,
      followUpAt: followUp ? new Date(`${followUp}+07:00`).toISOString() : undefined,
      ...(followUp && !task && completionId ? { taskId: completionId, requestId: requestId.current } : {}),
    };
    try {
    if (!saved) {
      const response = await fetch("/api/activities", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok) {
        setError(json.error || "Không thể lưu nhật ký");
        return;
      }
      if (completionId && !followUp && !adverse) {
        pendingCompletion.current = completionId;
        setSaved(true);
      }
    }
    if (completionId && !followUp && !adverse) {
      const response = await fetch(`/api/care/${encodeURIComponent(completionId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      }).catch(() => null);
      if (!response?.ok) {
        setError("Nhật ký đã lưu. Chưa xác nhận được lịch đã hoàn thành. Bạn có thể thử lại bước hoàn thành.");
        router.refresh();
        return;
      }
    }
    setOpen(false);
    router.refresh();
    } catch {
      setError("Kết nối bị gián đoạn. Nội dung vẫn được giữ trên biểu mẫu; vui lòng thử lại.");
    } finally {
      setLoading(false);
    }
  }
  const form = open && (
    <form ref={formRef} className="entity-form" onSubmit={submit}>
            {!saved && <div className="form-grid">
              <label className="full">
                Đơn hàng liên quan
                <select name="orderId" key={orderData.loading ? "loading" : "ready"} value={relatedOrderId} onChange={event => setRelatedOrderId(event.target.value)}>
                  <option value="">Không gắn đơn hàng</option>
                  {availableOrders.map((order) => (
                    <option key={order.id} value={order.id}>
                      {order.code} · {order.orderDate}{order.channel ? ` · ${order.channel}` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Kênh chăm sóc
                <select name="channel" defaultValue={zaloOnly ? "Zalo" : task?.channel}>
                  {!zaloOnly && <option>Gọi điện</option>}
                  <option>Zalo</option>
                  {!zaloOnly && <><option>Facebook</option><option>SMS</option><option>Trực tiếp</option></>}
                </select>
              </label>
              <label>
                Nhân viên
                <select name="employee" defaultValue={employees?.includes(task?.owner || "") ? task?.owner : employees?.includes(customer?.owner || "") ? customer?.owner : employees?.[0]}>
                  {(employees || ["Vân Anh", "Trâm", "Linh", "Ly", "Phước An"]).map(name => <option key={name}>{name}</option>)}
                </select>
              </label>
              <label className="full">
                Mục đích
                <select name="purpose" defaultValue={task?.purpose}>
                  {task?.purpose && <option value={task.purpose}>Theo lịch · {task.purpose}</option>}
                  <option>Hỏi thăm cảm nhận khách hàng mới</option>
                  <option>Duy trì tương tác / Lấy feedback</option>
                  <option>Khách chăm đặc biệt</option>
                  <option>Khách hết liệu trình</option>
                  <option>Gửi ưu đãi / hoạt động công ty trong tháng</option>
                  {extraOptions("purpose")}
                </select>
              </label>
              <label>
                Liên lạc
                <select name="contactStatus" value={contact} onChange={event => { setContact(event.target.value); setFollowUp(""); setInteractionTab("feedback"); setFeedback(""); setResult(event.target.value === "Liên lạc được" ? "Chưa mua" : ["Không nghe máy", "Không phản hồi tin nhắn", "Thuê bao / Sai số"].includes(event.target.value) ? "Không liên lạc được" : "Chưa ghi nhận"); }}>
                  <option>Liên lạc được</option>
                  <option>Không nghe máy</option>
                  <option>Không phản hồi tin nhắn</option>
                  <option>Thuê bao / Sai số</option>
                  {extraOptions("contactStatus")}
                </select>
              </label>
              {contact === "Liên lạc được" && <div className="full filter-chips">
                <button type="button" className={`chip ${interactionTab === "feedback" ? "active" : ""}`} onClick={() => { setInteractionTab("feedback"); setResult("Chưa mua"); }}>Chia sẻ cảm nhận</button>
                <button type="button" className={`chip ${interactionTab === "complaint" ? "active" : ""}`} onClick={() => { setInteractionTab("complaint"); setFeedback(""); setFollowUp(""); setResult("Yêu cầu đổi trả"); }}>Phản ánh / Khiếu nại</button>
              </div>}
              {contact === "Liên lạc được" && interactionTab === "feedback" && <>
                <label>Tình trạng dùng<select name="usageStatus" value={usageStatus} onChange={event => setUsageStatus(event.target.value)}>
                  <option value="">Mua giùm chưa rõ</option><option>Đã dùng hết</option><option>Đang sử dụng</option><option>Tạm ngưng</option><option>Sử dụng chậm</option>
                  {extraOptions("usageStatus")}
                </select></label>
                {usageStatus === "Sử dụng chậm" && <a className="secondary-button" target="_blank" rel="noopener"
                  href={`/customers/${encodeURIComponent(customerId)}?tab=orders&cycles=1#sku-preview`}>Đổi ngày dự kiến hết</a>}
                <label>Khách chia sẻ<select value={feedback} onChange={event => setFeedback(event.target.value)}>
                  <option value="">Chưa ghi nhận</option><option>Hài lòng - cho feedback</option><option value="Hài lòng - chưa feedback">Hài lòng</option><option>Bình thường - dùng duy trì sức khỏe</option><option>Chưa thấy hiệu quả</option>
                  <option value="adverse">Dị ứng / Phản ứng phụ</option>
                  {extraOptions("customerFeedback")}
                </select></label>
              </>}
              {feedback === "adverse" && <label className="full">Sản phẩm khách phản ánh
                {relatedOrder ? <select key={relatedOrder.id} name="reactionSku" required defaultValue={reactionProducts.length === 1 ? reactionProducts[0].sku : ""}>
                  <option value="">{reactionProducts.length ? "Chọn sản phẩm trong đơn" : "Đơn này chưa có SKU"}</option>
                  {reactionProducts.map(item => <option key={item.sku} value={item.sku}>{item.name} · {item.sku}</option>)}
                </select> : <input name="reactionSku" required maxLength={120} placeholder="Chọn đơn phía trên hoặc nhập SKU nếu không gắn đơn" />}
              </label>}
              {interactionTab === "complaint" ? <label>Vấn đề phản ánh
                <select name="complaintType"><option>Yêu cầu hoàn trả</option><option>Đổi hàng</option><option>Khác</option></select>
              </label> : <label>Kết quả
                <select name="result" value={result} onChange={event => { setResult(event.target.value); setFollowUp(""); }}>
                  {contact === "Liên lạc được" ? <>
                    <option value="Mua lại">Mua hàng</option>
                    <option>Cân nhắc</option><option>Đã mua đại lý</option><option>Từ chối</option>
                    <option>Yêu cầu đổi trả</option><option>Hẹn mua</option><option>Chưa mua</option>
                    <option>Chưa ghi nhận</option>
                  </> : <>
                    <option>Không liên lạc được</option><option>Chưa ghi nhận</option>
                  </>}
                  {extraOptions("result")}
                  <option>Hẹn gọi lại</option>
                </select>
              </label>}
              {interactionTab === "complaint" && <input type="hidden" name="result" value={result} />}
              {result === "Mua lại" && <label>Đơn khách vừa mua
                <select name="purchaseOrderId" defaultValue="">
                  <option value="">Chờ gắn đơn</option>
                  {availableOrders.map(item => <option key={item.id} value={item.id}>{item.code} · {item.orderDate}</option>)}
                </select>
              </label>}
              {["Hẹn gọi lại", "Hẹn mua", "Cân nhắc"].includes(result) ? <fieldset className="full">
                <legend>Lịch hẹn tiếp theo</legend>
                <label>Ngày giờ <input type="datetime-local" value={followUp} required onChange={event => setFollowUp(event.target.value)} /></label>
                <label>Kênh hẹn<select name="followUpChannel"><option value="call">Gọi điện</option><option value="same">Tiếp tục kênh hiện tại</option></select></label>
                <button type="button" className="secondary-button" onClick={() => setFollowUp(new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16))}>+2 giờ</button>
                <button type="button" className="secondary-button" onClick={() => setFollowUp(new Date(Date.now() + 31 * 3600000).toISOString().slice(0, 10) + "T09:00")}>Sáng mai 09:00</button>
              </fieldset> : null}
              {result === "Chưa mua" || result === "Từ chối" ? <fieldset className="full"><legend>Lý do chưa mua {result === "Chưa mua" ? "(chọn ít nhất một)" : ""}</legend>
                {availableReasons.map(item => <label key={item} className="check-label">
                  <input type="checkbox" name="noPurchaseReason" value={item}
                    onChange={item === "Khác" ? event => setOtherReason(event.target.checked) : undefined} /> {item}
                </label>)}
              </fieldset> : null}
              {result === "Từ chối" && <label className="check-label full">
                <input type="checkbox" name="stopUsing" /> Chuyển khách sang Ngưng sử dụng vì chưa thấy hiệu quả
              </label>}
              {contact === "Liên lạc được" && interactionTab === "feedback" && result !== "Hẹn gọi lại" && <>
              <label>
                Hài lòng (1–5)
                <select name="satisfaction">
                  <option value="">Chưa đánh giá</option>
                  {[1, 2, 3, 4, 5].map((number) => (
                    <option key={number}>{number}</option>
                  ))}
                </select>
              </label>
              <label>
                Ngày dự kiến hết liệu trình
                <input name="productEndDate" type="date" />
              </label>
              <label>
                Mục tiêu sức khỏe
                <select name="healthGoal"><option value="">Chưa ghi nhận</option>{healthGoals.map(value => <option key={value}>{value}</option>)}</select>
              </label>
              </>}
              {interactionTab !== "complaint" && <label className="full">
                Ghi chú
                <textarea name="note" rows={3} required={otherReason || feedback === "adverse"} />
              </label>}
              {archivedTemplates?.length ? <label className="full">Mẫu Zalo đã gửi
                <select defaultValue="" onChange={event => {
                  const note = event.currentTarget.form?.elements.namedItem("note") as HTMLTextAreaElement | null;
                  const channel = event.currentTarget.form?.elements.namedItem("channel") as HTMLSelectElement | null;
                  if (event.target.value && channel && note) {
                    channel.value = "Zalo";
                    note.value = [note.value.trim(), `Đã gửi tin nhắn Zalo định kỳ (Mẫu ${event.target.value})`].filter(Boolean).join("\n");
                  }
                }}><option value="">Chọn mẫu</option>
                  {archivedTemplates.map((title, index) => <option value={index + 1} key={title}>{title}</option>)}</select>
              </label> : null}
              {interactionTab !== "complaint" && <label className="check-label full"><input type="checkbox" name="pinNote" /> Ghim ghi chú</label>}

              {!inline && !complete && task && task.status !== "done" && <label className="check-label full">
                <input type="checkbox" name="completeTask" defaultChecked /> Hoàn thành nhiệm vụ {task.purpose}
              </label>}
              {!task && taskOptions.length > 0 && <label className="full">
                Hoàn thành nhiệm vụ
                <select name="selectedTask" defaultValue={taskOptions[0].id}>
                  <option value="">Chăm ngoài lịch</option>
                  {taskOptions.map(item => <option key={item.id} value={item.id}>{item.purpose} · {item.dueAt.slice(0, 10)}</option>)}
                </select>
              </label>}
              {!task && !taskOptions.length && <p>{taskLookup ? "Đang tải nhiệm vụ…" : "Chăm ngoài lịch"}</p>}
            </div>}
            {!saved && orderData.error && <p className="form-error">{orderData.error} <button type="button" className="secondary-button" onClick={orderData.retry}>Tải lại đơn</button></p>}
            {error && <p className="form-error">{error}</p>}
            <footer>
              <button
                type="button"
                className="secondary-button"
                disabled={loading}
                onClick={() => setOpen(false)}
              >
                Hủy
              </button>
              {!saved && <button className="primary-button" disabled={loading || taskLookup || optionsLoading || orderData.loading || !!orderData.error}>
                {loading ? "Đang lưu..." : (interactionTab === "complaint" || feedback === "adverse" || result === "Yêu cầu đổi trả") && !healthTicket.current ? "Tiếp tục tạo phiếu" : followUp ? "Lưu và tạo lịch hẹn" : "Lưu nhật ký"}
              </button>}
              {saved && <button className="primary-button" disabled={loading}>Thử hoàn thành lại</button>}
            </footer>
    </form>
  );
  const ticket = reactionDraft && customer && <CreateTicketButton
      customers={[customer]} employees={(employees || [customer.owner]).filter(Boolean).map(name => ({ id: name, name }))} customerId={customerId} orders={availableOrders} products={products} orderCode={reactionDraft.orderCode} reactionSku={reactionDraft.sku}
      initialOpen embedded={!reactionDraft.health} complaintTitle={reactionDraft.complaintTitle} requestId={requestId.current} reactionDraft={reactionDraft.health ? reactionDraft.note : undefined} requestDraft={!reactionDraft.health ? reactionDraft.note : undefined}
      onCancel={() => setReactionDraft(null)} onCreated={(id, description) => {
        if (!reactionDraft.health) complaintNote.current = description;
        healthTicket.current = id;
        setReactionDraft(null);
        requestAnimationFrame(() => formRef.current?.requestSubmit());
      }} />;
  const content = <><div hidden={Boolean(reactionDraft)}>{form}</div>{reactionDraft && !reactionDraft.health && ticket}</>;
  return <>
    {(!inline || !open) && <button type="button" className={complete ? "secondary-button care-complete-button" : task ? "secondary-button" : "primary-button"} disabled={loading} onClick={async () => {
      if (!complete || !task) return openForm();
      setLoading(true);
      try {
        const response = await fetch(`/api/care/${encodeURIComponent(task.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: "done" }),
        });
        if (response.ok) router.refresh();
        else {
          const failure = await response.json();
          if (failure.code === "CARE_LOG_REQUIRED") await openForm();
          else alert(failure.error || "Không thể cập nhật lịch.");
        }
      } catch {
        alert("Không thể kết nối để cập nhật lịch.");
      } finally {
        setLoading(false);
      }
    }}>
      <MessageSquarePlus size={16} />{complete ? "Hoàn thành" : "Ghi nhận chăm sóc"}
    </button>}
    {reactionDraft?.health && ticket}
    {inline ? content : open && <Modal drawer suspended={Boolean(reactionDraft?.health)} title={reactionDraft && !reactionDraft.health ? "Tạo phiếu yêu cầu" : "Nhật ký chăm sóc"}
      description="Liên kết lần chăm sóc với đơn hàng và thời điểm tái mua."
      onClose={() => { if (reactionDraft) setReactionDraft(null); else if (!loading) setOpen(false); }}>{content}</Modal>}
  </>;
}
