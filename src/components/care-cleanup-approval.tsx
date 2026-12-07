"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

export function CareCleanupApproval({ revision, owner, segment, approvedBy, canApply, changeCount }: {
  revision: string; owner: string; segment: string; approvedBy?: string; canApply: boolean; changeCount: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const action = approvedBy ? "apply" : "approve";
    if (action === "apply" && !window.confirm(`Áp dụng phương án đã duyệt cho tối đa ${changeCount} lịch?`)) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/care/cleanup", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, revision, owner, segment, note: form.get("note"), capacity: form.get("capacity") }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Chưa xử lý được phương án.");
      setMessage(result.stats ? `Đã lưu trữ ${result.stats.archived}, dời hạn ${result.stats.rescheduled}, bỏ qua ${result.stats.skipped} lịch.` : "Đã duyệt phương án.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Chưa xử lý được phương án.");
    } finally { setBusy(false); }
  }

  return <form className="panel-head" onSubmit={submit}>
    {approvedBy ? <p>Đã được {approvedBy} duyệt. {changeCount ? "" : "Không có lịch cần thay đổi."}</p> : <>
      <label>Ghi chú duyệt <input name="note" maxLength={500} /></label>
      <button className="secondary-button" disabled={busy}>Duyệt phương án</button>
    </>}
    {approvedBy && canApply && changeCount > 0 && <>
      <label>Giới hạn lịch/người/ngày <input name="capacity" type="number" min={1} max={200} defaultValue={40} required /></label>
      <button className="primary-button" disabled={busy}>Áp dụng phương án</button>
    </>}
    {message && <p role="status">{message}</p>}
  </form>;
}
