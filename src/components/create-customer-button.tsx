"use client";
import { acquisitionSources } from "@/lib/customer-acquisition";
import { Plus } from "lucide-react";
import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "./modal";
import { customerSegments, healthGoals } from "@/lib/customer-options";
export function CreateCustomerButton() {
  const [open, setOpen] = useState(false),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    router = useRouter();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(20_000),
        body: JSON.stringify(
          Object.fromEntries(new FormData(e.currentTarget).entries()),
        ),
      }),
        json = await res.json();
      if (!res.ok) {
        setError(json.error || "Không thể tạo khách hàng");
        return;
      }
      setOpen(false);
      router.refresh();
    } catch {
      setError("Chưa nhận được xác nhận lưu. Nội dung vẫn được giữ lại; vui lòng kiểm tra kết nối và thử lại.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <button className="primary-button" onClick={() => { setError(""); setOpen(true); }}>
        <Plus size={18} />
        Thêm khách hàng
      </button>
      {open && (
        <Modal
          title="Thêm khách hàng"
          description="Tạo hồ sơ khách hàng mới trong CRM."
          onClose={() => setOpen(false)}
        >
          <form className="entity-form" onSubmit={submit}>
            <div className="form-grid">
              <label className="full">
                Tên khách hàng
                <input name="name" required />
              </label>
              <label>
                Số điện thoại
                <input name="phone" required />
              </label>
              <label>Nguồn khách<select name="acquisitionSource" defaultValue="" required>
                <option value="" disabled>Chọn nguồn khách</option>
                {acquisitionSources.map(source => <option key={source}>{source}</option>)}
              </select></label>
              <label>
                Nhân viên phụ trách
                <input
                  name="owner"
                  placeholder="Tự nhận theo tài khoản nếu không chọn"
                />
              </label>
              <label>
                Phân nhóm
                <select name="segment">
                  {customerSegments.map(value => <option key={value}>{value}</option>)}
                </select>
              </label>
              <label>
                Mục tiêu sức khỏe
                <select name="healthGoal">
                  {healthGoals.map(value => <option key={value}>{value}</option>)}
                </select>
              </label>
              <label>
                Ngày sinh
                <input name="birthDate" type="date" />
              </label>
              <label>
                Lịch chăm sóc đầu tiên
                <input name="nextCare" type="date" />
              </label>
            </div>
            {error && <p className="form-error">{error}</p>}
            <footer>
              <button
                type="button"
                className="secondary-button"
                onClick={() => setOpen(false)}
              >
                Hủy
              </button>
              <button className="primary-button" disabled={loading}>
                {loading ? "Đang lưu..." : "Tạo khách hàng"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}
