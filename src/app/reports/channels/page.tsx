import Link from "next/link";
import { redirect } from "next/navigation";
import { writeAudit } from "@/lib/audit";
import { getCurrentUser } from "@/lib/current-user";
import { collections } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { loadSalesChannels, salesChannelCollection, salesChannelGroups, salesChannelKey, type SalesChannel } from "@/lib/sales-channel-map";
import { canSeeAll, hasPermission } from "@/lib/session";

async function saveChannel(form: FormData) {
  "use server";
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "reports") || !hasDatabase()) redirect("/");
  const code = salesChannelKey(String(form.get("code") ?? ""));
  const label = String(form.get("label") ?? "").trim();
  const group = salesChannelGroups.find(value => value === form.get("group"));
  if (!code || code.length > 80 || !label || label.length > 80 || !group) redirect("/reports/channels?error=1");
  const collection = (await getDatabase()).collection<SalesChannel & { _id: string }>(salesChannelCollection);
  const next = { code, label, group };
  const previous = await collection.findOneAndUpdate({ _id: code }, { $set: next }, { upsert: true, returnDocument: "before" });
  await writeAudit(user, "update", "sales_channel_map", code, previous, next);
  redirect("/reports/channels?saved=1");
}

export default async function ChannelPage({ searchParams }: { searchParams: Promise<{ code?: string; saved?: string; error?: string }> }) {
  const [user, params] = await Promise.all([getCurrentUser(), searchParams]);
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "reports")) redirect("/");
  const configured = await loadSalesChannels();
  const db = hasDatabase() ? await getDatabase() : null;
  const originals = db ? await db.collection(collections.orders).distinct<string>("channel", { channel: { $type: "string" } }) : [];
  const overrides = db ? await db.collection(collections.orders).distinct<string>("reportAdjustment.channel", { "reportAdjustment.channel": { $type: "string" } }) : [];
  const codes = [...new Set([...configured.keys(), ...[...originals, ...overrides].map(salesChannelKey).filter(Boolean)])].sort();
  const code = salesChannelKey(params.code || "");
  const current = configured.get(code);
  return <>
    <div className="page-heading"><h1>Danh mục kênh bán</h1><Link href="/reports">Về báo cáo tổng quan</Link></div>
    <section className="panel list-panel">
      <form className="panel-head" action={saveChannel} key={code}>
        <label>Mã kênh <input name="code" defaultValue={code} maxLength={80} required /></label>
        <label>Tên hiển thị <input name="label" defaultValue={current?.label} maxLength={80} required /></label>
        <label>Nhóm <select name="group" defaultValue={current?.group ?? ""} required><option value="">Chọn nhóm</option>
          {salesChannelGroups.map(group => <option key={group}>{group}</option>)}</select></label>
        <button className="primary-button">Lưu kênh</button>
      </form>
      {params.saved && <p role="status">Đã lưu kênh bán.</p>}
      {params.error && <p role="alert">Nhập mã, tên hiển thị và chọn nhóm kênh.</p>}
      <div className="table-wrap"><table>
        <thead><tr><th>Mã kênh</th><th>Tên hiển thị</th><th>Nhóm</th><th>Thao tác</th></tr></thead>
        <tbody>{codes.map(key => <tr key={key}><td>{key}</td><td>{configured.get(key)?.label || "Chưa phân loại"}</td>
          <td>{configured.get(key)?.group || "—"}</td><td><Link href={`/reports/channels?code=${encodeURIComponent(key)}`}>Chỉnh</Link></td></tr>)}</tbody>
      </table></div>
    </section>
  </>;
}
