"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "./modal";
import type { CareActivity, SalesOrder } from "@/lib/types";

export function UpdateCareResult({ activity, orders, pinOnly }: { activity: CareActivity; orders: SalesOrder[]; pinOnly?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(fields: object) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/activities/${encodeURIComponent(activity.id)}`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(fields),
      });
      if (!response.ok) {
        setError((await response.json()).error || "Ch\u01b0a l\u01b0u \u0111\u01b0\u1ee3c.");
        return;
      }
      setOpen(false);
      router.refresh();
    } catch { setError("M\u1ea5t k\u1ebft n\u1ed1i. Vui l\u00f2ng th\u1eed l\u1ea1i."); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" className="secondary-button" disabled={busy} onClick={() => {
      if (pinOnly) void save({ pinned: false }); else setOpen(true);
    }}>{pinOnly ? "B\u1ecf ghim" : "C\u1eadp nh\u1eadt k\u1ebft qu\u1ea3"}</button>
    {pinOnly && error && <p role="alert">{error}</p>}
    {open && <Modal drawer title={"C\u1eadp nh\u1eadt k\u1ebft qu\u1ea3"} description={activity.purpose} onClose={() => { if (!busy) setOpen(false); }}>
      <form className="entity-form" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void save({ result: form.get("result"), orderId: form.get("orderId"), pinned: form.get("pinned") === "on" });
      }}>
        <label>{"K\u1ebft qu\u1ea3"}<select name="result" defaultValue={activity.result}>
          {[...new Set([activity.result, "Mua l\u1ea1i", "H\u1eb9n mua", "C\u00e2n nh\u1eafc"])].map(result =>
            <option key={result} value={result}>{result === "Mua l\u1ea1i" ? "Mua h\u00e0ng" : result}</option>)}
        </select></label>
        <label>{"\u0110\u01a1n li\u00ean quan"}<select name="orderId" defaultValue={activity.orderId || ""}>
          <option value="">{"Ch\u01b0a g\u1eafn \u0111\u01a1n"}</option>
          {orders.filter(order => order.status === "Mua h\u00e0ng").map(order => <option key={order.id} value={order.id}>{order.code}   {order.orderDate}</option>)}
        </select></label>
        {activity.note && <label className="check-label"><input type="checkbox" name="pinned" defaultChecked={Boolean(activity.pinnedAt)} /> {"Ghim ghi ch\u00fa"}</label>}
        {error && <p role="alert">{error}</p>}
        <footer><button className="primary-button" disabled={busy}>{"L\u01b0u k\u1ebft qu\u1ea3"}</button></footer>
      </form>
    </Modal>}
  </>;
}
