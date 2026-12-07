"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

export function OrderGiftSplit({ id, index, signature, quantity, confirmed, automatic, suggested, lineKey, needsReview, guidance }: {
  id: string; index: number; signature: string; quantity: number; confirmed: number | null; suggested: number | null;
  lineKey: string; needsReview: boolean;
  guidance?: string;
  automatic: number | null;
}) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const giftUnits = Number(new FormData(event.currentTarget).get("giftUnits"));
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/reports/orders/${encodeURIComponent(id)}/gift-split`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ index, signature, giftUnits, lineKey }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "Chưa lưu được.");
      setMessage("Đã xác nhận.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Chưa lưu được.");
    } finally { setBusy(false); }
  }
  return <details>
    <summary>{confirmed !== null ? `${quantity - confirmed} bán · ${confirmed} tặng`
      : needsReview ? "Dòng sản phẩm đã đổi · Cần xác nhận lại"
      : automatic !== null ? `CTKM2026 · ${quantity - automatic} bán · ${automatic} tặng`
      : suggested !== null ? `Gợi ý ${quantity - suggested} bán · ${suggested} tặng` : "Đối soát số bán và tặng"}</summary>
    <form onSubmit={save}>
      {guidance && <small>{guidance}</small>}
      <label>Số tặng <input name="giftUnits" type="number" min="0" max={quantity} step="1" defaultValue={confirmed ?? automatic ?? suggested ?? 0} required /></label>
      <button type="submit" className="secondary-button" disabled={busy}>Xác nhận</button>
      {message && <small role="status">{message}</small>}
    </form>
  </details>;
}
