"use client";

import { useState, type FormEvent } from "react";
import { careOptionGroups, type CareOptions } from "@/lib/care-options";
import { Modal } from "./modal";

export function CareOptionsButton() {
  const [options, setOptions] = useState<CareOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const groups = Object.entries(careOptionGroups) as [keyof CareOptions, string][];
  async function open() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/care/options", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setOptions((await response.json()).options);
    } catch {
      setMessage("Chưa tải được danh mục. Vui lòng thử lại.");
    } finally { setBusy(false); }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = Object.fromEntries(groups.map(([key]) => [key, String(form.get(key) ?? "").split(/\r?\n/).map(value => value.trim()).filter(Boolean)]));
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/care/options", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(values),
      });
      if (!response.ok) {
        setMessage((await response.json()).error || "Chưa lưu được danh mục.");
        return;
      }
      setOptions(null);
      setMessage("Đã lưu danh mục chăm sóc.");
    } catch { setMessage("Chưa lưu được danh mục. Vui lòng thử lại."); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" className="secondary-button" disabled={busy} onClick={open}>Danh mục chăm sóc</button>
    {!options && message && <span role="status">{message}</span>}
    {options && <Modal drawer title="Danh mục chăm sóc" description="Mỗi dòng là một lựa chọn bổ sung. Xóa dòng để ẩn lựa chọn khỏi lần ghi nhận mới." onClose={() => !busy && setOptions(null)}>
      <form className="entity-form" onSubmit={save}>
        <div className="form-grid">
          {groups.map(([key, label]) => <label key={key}>{label}
            <textarea name={key} rows={3} defaultValue={(options[key] ?? []).join("\n")} />
          </label>)}
        </div>
        {message && <p role="alert">{message}</p>}
        <footer><button type="button" className="secondary-button" disabled={busy} onClick={() => setOptions(null)}>Hủy</button>
          <button className="primary-button" disabled={busy}>{busy ? "Đang lưu…" : "Lưu danh mục"}</button></footer>
      </form>
    </Modal>}
  </>;
}
