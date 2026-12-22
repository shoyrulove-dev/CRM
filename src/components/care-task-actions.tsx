"use client";
import type { ProductOption } from "@/lib/types";
import { CalendarClock, CheckCircle2, Pencil, Trash2 } from "lucide-react";
import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "./modal";
import { CreateActivityButton } from "./create-activity-button";
import type { CareTask } from "@/lib/types";
import { isCareOccasion } from "@/lib/care-occasion";
type Employee = { id: string; name: string };
const localInput = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
};
export function CareTaskActions({
  task,
  employees,
  activityEmployees,
  products,
}: {
  task: CareTask;
  employees: Employee[];
  activityEmployees?: string[];
  products?: ProductOption[];
}) {
  const [loading, setLoading] = useState(false),
    [open, setOpen] = useState(false),
    [completing, setCompleting] = useState(false),
    router = useRouter();
  async function patch(body: Record<string, unknown>) {
    setLoading(true);
    const response = await fetch(`/api/care/${encodeURIComponent(task.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    setLoading(false);
    if (response.ok) {
      setOpen(false);
      setCompleting(false);
      router.refresh();
    } else alert((await response.json()).error || "Không thể cập nhật lịch.");
  }
  async function edit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await patch({
      purpose: form.get("purpose"),
      dueAt: new Date(String(form.get("dueAt"))).toISOString(),
      owner: form.get("owner"),
      channel: form.get("channel"),
    });
  }
  async function postpone(days: number) {
    const due = new Date(task.dueAt);
    due.setDate(due.getDate() + days);
    await patch({ dueAt: due.toISOString(), status: "due" });
  }
  async function remove() {
    if (!confirm("Xóa lịch chăm sóc này? Thao tác này không thể hoàn tác."))
      return;
    setLoading(true);
    const response = await fetch(`/api/care/${encodeURIComponent(task.id)}`, {
      method: "DELETE",
    });
    setLoading(false);
    if (response.ok) router.refresh();
    else alert((await response.json()).error || "Không thể xóa lịch.");
  }
  return (
    <div className="care-actions">
      {task.status === "missed" ? null : <>
      {task.customerId && task.status !== "done" && !isCareOccasion(task) ?
        <CreateActivityButton complete customerId={task.customerId} orders={[]} task={task}
          customer={{ id: task.customerId, name: task.customer, phone: task.phone, owner: task.owner }}
          employees={activityEmployees || employees.map(employee => employee.name)} products={products} /> :
      <button
        className={task.status === "done" ? "secondary-button" : "secondary-button care-complete-button"}
        disabled={loading || task.status === "done"}
        onClick={() => isCareOccasion(task) ? setCompleting(true) : patch({ status: "done" })}
      >
        <CheckCircle2 size={15} />
        {task.status === "done" ? "Đã hoàn thành" : "Hoàn thành"}
      </button>}
      <button
        className="icon-action"
        title="Sửa lịch"
        onClick={() => setOpen(true)}
      >
        <Pencil size={15} />
      </button>
      {task.status !== "done" && (
        <button
          className="icon-action"
          title="Hoãn 1 ngày"
          onClick={() => postpone(1)}
        >
          <CalendarClock size={15} />
          <small>+1</small>
        </button>
      )}
      <button className="icon-action danger" title="Xóa lịch" onClick={remove}>
        <Trash2 size={15} />
      </button>
      </>}
      {completing && <Modal title="Hoàn thành lịch dịp lễ" description="Nhập ghi chú ngắn hoặc để trống nếu đã ghi nhận cuộc gọi hay tin nhắn trong ngày." onClose={() => setCompleting(false)}>
        <form className="entity-form" onSubmit={event => {
          event.preventDefault();
          void patch({ status: "done", completionNote: new FormData(event.currentTarget).get("completionNote") });
        }}>
          <label>Ghi chú<textarea name="completionNote" maxLength={500} /></label>
          <button className="primary-button" disabled={loading}>Xác nhận hoàn thành</button>
        </form>
      </Modal>}
      {open && (
        <Modal
          drawer
          title="Sửa lịch chăm sóc"
          description="Thay đổi nội dung, thời gian hoặc người phụ trách."
          onClose={() => setOpen(false)}
        >
          <form className="entity-form" onSubmit={edit}>
            <div className="form-grid">
              <label className="full">
                Nội dung
                <input name="purpose" defaultValue={task.purpose} required />
              </label>
              <label>
                Ngày giờ
                <input
                  name="dueAt"
                  type="datetime-local"
                  defaultValue={localInput(task.dueAt)}
                  required
                />
              </label>
              <label>
                Phụ trách
                <select name="owner" defaultValue={task.owner}>
                  {!employees.some(employee => employee.name === task.owner) && <option value={task.owner}>{task.owner || "Chưa phân công"}</option>}
                  {employees.map((employee) => (
                    <option key={employee.id} value={employee.name}>
                      {employee.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Kênh
                <select name="channel" defaultValue={task.channel}>
                  <option>Gọi điện</option>
                  <option>Zalo</option>
                  <option>Facebook</option>
                  <option>SMS</option>
                  <option>Trực tiếp</option>
                </select>
              </label>
            </div>
            <div className="postpone-row">
              <span>Hoãn nhanh:</span>
              <button type="button" onClick={() => postpone(1)}>
                1 ngày
              </button>
              <button type="button" onClick={() => postpone(7)}>
                7 ngày
              </button>
              <button type="button" onClick={() => postpone(30)}>
                30 ngày
              </button>
            </div>
            <footer>
              <button
                type="button"
                className="secondary-button"
                onClick={() => setOpen(false)}
              >
                Hủy
              </button>
              <button className="primary-button" disabled={loading}>
                {loading ? "Đang lưu..." : "Lưu thay đổi"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {task.status !== "missed" && task.customerId && activityEmployees &&
        <CreateActivityButton customerId={task.customerId} orders={[]} task={task}
          customer={{ id: task.customerId, name: task.customer, phone: task.phone, owner: task.owner }}
          employees={activityEmployees} products={products} />}
    </div>
  );
}
