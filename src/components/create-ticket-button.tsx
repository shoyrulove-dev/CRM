"use client";
import { healthTicketFields } from "@/lib/health-ticket";
import { Plus, TicketPlus } from "lucide-react";
import { FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "./modal";
import type { Customer, ProductOption } from "@/lib/types";
import { useCustomerOrders, type FormOrder } from "./use-customer-orders";
type Employee = { id: string; name: string };
export function CreateTicketButton({ customers, employees = [], customerId, orderCode, orders = [], products = [], compact = false, initialOpen = false, loadOrdersOnDemand = false, reactionDraft, reactionSku, requestDraft, requestId, initialPriority, embedded = false, complaintTitle, onCreated, onCancel }: { customers: Pick<Customer, "id" | "name" | "phone" | "owner">[]; employees?: Employee[]; customerId?: string; orderCode?: string; orders?: FormOrder[]; products?: ProductOption[]; compact?: boolean; initialOpen?: boolean; loadOrdersOnDemand?: boolean; reactionDraft?: string; reactionSku?: string; requestDraft?: string; requestId?: string; initialPriority?: string; embedded?: boolean; complaintTitle?: string; onCreated?: (id: string, description: string) => void; onCancel?: () => void }) {
  const [open, setOpen] = useState(initialOpen), [error, setError] = useState(""), [loading, setLoading] = useState(false);
  const [customer, setCustomer] = useState(customerId || ""), [order, setOrder] = useState(orderCode || "");
  const healthSectionId = useId();
  const [healthEnabled, setHealthEnabled] = useState(Boolean(reactionDraft));
  const [resolution, setResolution] = useState("");
  const [search, setSearch] = useState("");
  const needle = search.trim().toLocaleLowerCase("vi");
  const digits = /^[\d+ .()-]+$/.test(needle) ? needle.replace(/\D/g, "").replace(/^84(?=\d{9}$)/, "0") : "";
  const matches = needle ? customers.filter(item => `${item.name} ${item.id} ${item.phone}`.toLocaleLowerCase("vi").includes(needle) ||
    (digits && (item.phone || "").replace(/\D/g, "").replace(/^84(?=\d{9}$)/, "0").includes(digits))).slice(0, 7) : [];
  const chosen = customers.find(item => item.id === customer);
  const formRef = useRef<HTMLFormElement>(null);
  const draftKey = `nichiei-ticket-draft-${customerId || "all"}`;
  useEffect(() => {
    if (!open || !formRef.current || embedded || reactionDraft || requestDraft) return;
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftKey) || "null") as Record<string, string> | null;
      if (!draft) return;
      for (const [name, value] of Object.entries(draft).filter(([name]) => ["title", "description"].includes(name))) {
        const field = formRef.current?.elements.namedItem(name);
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.value = value;
      }
    } catch { /* A damaged browser draft must not block the form. */ }
  }, [open, draftKey, customerId, orderCode, embedded, reactionDraft, requestDraft]);
  const router = useRouter();
  const orderData = useCustomerOrders(orders, customer, "tickets", loadOrdersOnDemand && open);
  const available = useMemo(() => orderData.orders.filter((item) => item.customerId === customer), [orderData.orders, customer]);
  const current = available.find((item) => item.code === order);
  async function submit(event: FormEvent<HTMLFormElement>) {
    if (!customer || orderData.loading || orderData.error) {
      event.preventDefault();
      if (!customer) setError("Vui lòng tìm và chọn khách hàng trước khi lưu.");
      return;
    }
    event.preventDefault(); setLoading(true); setError(""); const form = new FormData(event.currentTarget);
    const selected = customers.find((item) => item.id === customer);
    const returned = current?.products.find((item) => item.sku === form.get("returnProductSku"));
    const exchanged = products.find((item) => item.sku === form.get("exchangeProductSku"));
    try {
    const response = await fetch("/api/tickets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      careReaction: Boolean(reactionDraft), requestId, customerId: selected?.id, title: form.get("title"), description: form.get("description"), priority: form.get("priority"), owner: form.get("owner"), resolution: form.get("resolution"), orderCode: order,
      returnProductSku: returned?.sku || "", returnProductName: returned?.name || "", returnQuantity: form.get("returnQuantity"), exchangeProductSku: exchanged?.sku || "", exchangeProductName: exchanged?.name || "", exchangeQuantity: form.get("exchangeQuantity"),
      ...(healthEnabled ? { health: { ...Object.fromEntries(healthTicketFields.map(([field]) => [field, String(form.get(`health.${field}`) || "")])), medicalVisit: form.get("health.visit") === "yes" } } : {}),
    }) });
    const json = await response.json(); if (!response.ok) { setError(response.status === 401 ? "Phiên đăng nhập đã hết hạn. Nội dung đã được giữ lại; hãy đăng nhập rồi mở lại biểu mẫu." : json.error || "Không thể tạo phiếu"); setLoading(false); return; }
    if (!embedded) sessionStorage.removeItem(draftKey);
    setOpen(false); setLoading(false);
    if (onCreated) onCreated(json.data.id, String(form.get("description") || "")); else router.refresh();
    } catch {
      setError("Kết nối bị gián đoạn. Nội dung vẫn còn trên màn hình, vui lòng thử lưu lại.");
      setLoading(false);
    }
  }
  const close = () => { if (!loading) { setOpen(false); onCancel?.(); } };
  const form = <form ref={formRef} className="entity-form" onSubmit={submit} onChange={(event) => {
      const form = event.currentTarget;
      const values = Object.fromEntries([...new FormData(form).entries()].filter(([key]) => !key.startsWith("health.")));
      if (!embedded && !reactionDraft && !requestDraft) sessionStorage.setItem(draftKey, JSON.stringify({ ...values, orderCode: order }));
    }}><div className="form-grid">
      <div className="full">
        {chosen ? <p>Khách hàng đã chọn <strong>{chosen.name} · {chosen.phone}</strong>{!customerId && <> <button type="button" className="secondary-button" onClick={() => { setCustomer(""); setOrder(""); setSearch(""); }}>Chọn khách khác</button></>}</p>
          : <><label>Tìm khách hàng<input type="search" placeholder="Nhập SĐT, tên hoặc mã khách" value={search} onChange={e => setSearch(e.target.value)} /></label>
            {needle && (matches.length ? <ul className="ticket-customer-results">{matches.map(item => <li key={item.id}><button type="button" className="secondary-button" onClick={() => { setCustomer(item.id); setOrder(""); setError(""); }}>{item.name} · {item.phone} · {item.id}</button></li>)}</ul> : <p role="status">Không tìm thấy khách phù hợp.</p>)}
          </>}
      </div>
      <label className="full">Đơn hàng<select value={order} onChange={(e) => setOrder(e.target.value)} disabled={Boolean(orderCode) || orderData.loading}><option value="">{orderData.loading ? "Đang tải đơn của khách..." : "Không gắn đơn hàng"}</option>{available.map((item) => <option key={item.id} value={item.code}>{item.code} · {item.orderDate}</option>)}</select></label>
      <label className="full">Nội dung<input name="title" required defaultValue={reactionDraft ? "Dị ứng / Phản ứng phụ" : complaintTitle || (orderCode ? `Yêu cầu liên quan đơn ${orderCode}` : "")} placeholder="Tóm tắt yêu cầu" /></label>
      <label className="full">Mô tả<textarea name="description" rows={3} required={embedded} defaultValue={reactionDraft || requestDraft} /></label>
      <section className="full">
        <label className="check-label">
          <input type="checkbox" role="switch" aria-controls={healthSectionId} checked={healthEnabled} disabled={Boolean(reactionDraft)}
            onChange={event => setHealthEnabled(event.target.checked)} />
          Thông tin liên quan sức khỏe
        </label>
        <fieldset className="form-grid" id={healthSectionId} hidden={!healthEnabled} disabled={!healthEnabled}>
          {healthTicketFields.map(([field, label]) => <label key={field}>{label}
            {field === "sku" && current?.products.some(item => item.sku) ? <select name="health.sku" required={Boolean(reactionDraft)} defaultValue={reactionSku || ""}>
              <option value="">Chọn sản phẩm</option>
              {[...new Map(current.products.filter(item => item.sku).map(item => [item.sku, item])).values()]
                .map(item => <option value={item.sku} key={item.sku}>{item.name} · {item.sku}</option>)}
            </select> : <input name={`health.${field}`} type={field === "startedOn" ? "date" : "text"}
              required={Boolean(reactionDraft)} defaultValue={field === "symptoms" ? reactionDraft : field === "sku" ? reactionSku : undefined}
              maxLength={field === "sku" || field === "lot" ? 120 : 1000} />}
          </label>)}
          <label>Đã đi khám hoặc nhập viện<select name="health.visit"><option value="no">Không</option><option value="yes">Có</option></select></label>
        </fieldset>
      </section>
      <fieldset className="full"><legend>Ưu tiên</legend><div className="ticket-priority-options">
        {["Thấp", "Bình thường", "Cao", "Khẩn cấp"].map(priority => <label key={priority}>
          <input type="radio" name="priority" value={priority} defaultChecked={priority === (initialPriority || "Bình thường")} required />
          <span>{priority}</span>
        </label>)}
      </div></fieldset><label>Phụ trách<select key={customer} name="owner" defaultValue={customers.find((item) => item.id === customer)?.owner || employees[0]?.name || ""}>{employees.map((item) => <option key={item.id}>{item.name}</option>)}</select></label>
      <label className="full">Hướng xử lý đề xuất<select name="resolution" required value={resolution} onChange={event => setResolution(event.target.value)}><option value="" disabled>Chọn phương án</option><option>Thu hàng - Hoàn tiền</option><option>Đổi hàng</option><option>Điều chỉnh cách dùng</option><option>Khác</option></select></label>
      {(resolution === "Thu hàng - Hoàn tiền" || resolution === "Đổi hàng") && <><label>Sản phẩm thu/đổi<select name="returnProductSku" disabled={!current}><option value="">Không chọn</option>{current?.products.map((item, i) => <option key={`${item.sku}-${i}`} value={item.sku}>{item.name}</option>)}</select></label><label>Số lượng<input name="returnQuantity" type="number" min="1" defaultValue="1" /></label>
      </>}
      {resolution === "Đổi hàng" && <><label>Sản phẩm đổi sang<select name="exchangeProductSku"><option value="">Không chọn</option>{products.map((item) => <option key={item.sku} value={item.sku}>{item.name}{item.sku ? ` · ${item.sku}` : ""}</option>)}</select></label><label>Số lượng đổi<input name="exchangeQuantity" type="number" min="1" defaultValue="1" /></label></>}
    </div>{orderData.error && <p className="form-error">{orderData.error} <button type="button" className="secondary-button" onClick={orderData.retry}>Tải lại đơn</button></p>}{error && <p className="form-error">{error}</p>}<footer><button type="button" className="secondary-button" onClick={close}>Hủy</button><button className="primary-button" disabled={loading || orderData.loading || !!orderData.error}>{loading ? "Đang lưu..." : "Tạo phiếu"}</button></footer></form>;
  if (embedded) return open ? form : null;
  return <>{!reactionDraft && !requestDraft && <button className={compact ? "order-action" : "primary-button"} onClick={() => setOpen(true)}>{compact ? <TicketPlus size={14} /> : <Plus size={18} />}Tạo phiếu yêu cầu</button>}
    {open && <Modal drawer title={orderCode ? `Tạo phiếu từ đơn ${orderCode}` : "Tạo phiếu yêu cầu"} description="Theo dõi phản ánh, đổi trả hoặc yêu cầu phối hợp." onClose={close}>{form}</Modal>}
  </>;
}
