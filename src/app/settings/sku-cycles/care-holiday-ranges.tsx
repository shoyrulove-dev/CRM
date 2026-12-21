"use client";

import { useState } from "react";
import { groupHolidays, holidayLimit } from "@/lib/care-holidays";

export function CareHolidayRanges({ days }: { days: string[] }) {
  const [rows, setRows] = useState(() => groupHolidays(days).map((range, id) => ({ ...range, id })));
  const [nextId, setNextId] = useState(rows.length);

  return <fieldset>
    <legend>Ngày nghỉ của đội chăm sóc</legend>
    <p>Chọn cả ngày đầu và ngày cuối. Nếu chỉ nghỉ một ngày, chọn cùng ngày ở hai ô.</p>
    <p>Tối đa {holidayLimit} ngày nghỉ. Lịch rơi vào Chủ nhật hoặc ngày nghỉ đã nhập sẽ dời về ngày làm việc trước đó.</p>
    {rows.map((row, index) => <div className="form-grid" key={row.id}>
      <label>Từ ngày
        <input type="date" name="holidayStart" aria-label={`Từ ngày, khoảng ${index + 1}`} defaultValue={row.start} required />
      </label>
      <label>Đến ngày
        <input type="date" name="holidayEnd" aria-label={`Đến ngày, khoảng ${index + 1}`} defaultValue={row.end} required />
      </label>
      <div><button type="button" className="secondary-button" aria-label={`Bỏ khoảng nghỉ ${index + 1}`}
        onClick={() => setRows(current => current.filter(item => item.id !== row.id))}>Bỏ khoảng</button></div>
    </div>)}
    <button type="button" className="secondary-button" onClick={() => {
      setRows(current => [...current, { start: "", end: "", id: nextId }]);
      setNextId(nextId + 1);
    }}>Thêm khoảng nghỉ</button>
  </fieldset>;
}
