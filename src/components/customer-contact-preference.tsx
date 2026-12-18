"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";

export function CustomerContactPreference({ reason }: { reason?: "zalo-only" | "all" }) {
  const [enabled, setEnabled] = useState(Boolean(reason));
  const [choice, setChoice] = useState<string>(reason || "");
  const { pending } = useFormStatus();

  return <>
    <div className="customer-contact-actions">
    <label className="check-label">
      <input type="checkbox" role="switch" checked={enabled} disabled={pending}
        onChange={event => setEnabled(event.currentTarget.checked)} /> Không muốn được liên hệ
    </label>
    <button type="submit" className="secondary-button" disabled={pending}>
      {pending ? "Đang lưu…" : "Lưu tùy chọn liên hệ"}
    </button>
    </div>
    {enabled ? <label>
      Lý do từ chối
      <select name="contactReason" value={choice} required disabled={pending}
        onChange={event => setChoice(event.currentTarget.value)}>
        <option value="" disabled>Chọn lý do từ chối</option>
        <option value="zalo-only">Ngại nghe gọi - Chỉ nhận tin nhắn Zalo</option>
        <option value="all">Không làm phiền dưới mọi hình thức</option>
      </select>
    </label> : <input type="hidden" name="contactReason" value="normal" />}
  </>;
}

