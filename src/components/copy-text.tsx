"use client";

import { useState } from "react";

export function CopyText({ value, label = "Copy" }: { value: string; label?: string }) {
  const [message, setMessage] = useState("");
  return <><button type="button" className="secondary-button" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setMessage("\u0110\u00e3 sao ch\u00e9p"); }
    catch { setMessage("Ch\u01b0a sao ch\u00e9p \u0111\u01b0\u1ee3c"); }
  }}>{label}</button>{message && <small role="status">{message}</small>}</>;
}
