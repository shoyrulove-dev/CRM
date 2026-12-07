import type { CareStatus } from "@/lib/types";

export function StatusPill({ status }: { status: CareStatus | "paused" }) {
  const labels = {
    due: "Sắp đến hạn",
    overdue: "Quá hạn",
    done: "Đã hoàn thành",
    missed: "Bỏ lỡ",
    paused: "Đã ngưng chăm sóc",
  };
  return (
    <span className={`status status-${status}`}>
      <i />
      {labels[status]}
    </span>
  );
}
