"use client";

import { useState } from "react";

export function CustomerContactPreference({ reason }: { reason?: "zalo-only" | "all" }) {
  const [enabled, setEnabled] = useState(Boolean(reason));
  return <>
    <label className="check-label">
      <input type="checkbox" role="switch" checked={enabled} onChange={event => {
        const input = event.currentTarget;
        setEnabled(input.checked);
        if (!input.checked && input.form) {
          const select = input.form.elements.namedItem("contactReason") as HTMLSelectElement;
          select.value = "normal";
          input.form.requestSubmit();
        }
      }} /> {"Kh\u00f4ng mu\u1ed1n \u0111\u01b0\u1ee3c li\u00ean h\u1ec7"}
    </label>
    <select name="contactReason" aria-label={"L\u00fd do t\u1eeb ch\u1ed1i"} hidden={!enabled}
      defaultValue={reason || ""} onChange={event => event.currentTarget.form?.requestSubmit()}>
      <option value="" disabled>{"Ch\u1ecdn l\u00fd do t\u1eeb ch\u1ed1i"}</option>
      <option value="normal" hidden />
      <option value="zalo-only">{"Ng\u1ea1i nghe g\u1ecdi - Ch\u1ec9 nh\u1eadn tin nh\u1eafn Zalo"}</option>
      <option value="all">{"Kh\u00f4ng l\u00e0m phi\u1ec1n d\u01b0\u1edbi m\u1ecdi h\u00ecnh th\u1ee9c"}</option>
    </select>
  </>;
}

