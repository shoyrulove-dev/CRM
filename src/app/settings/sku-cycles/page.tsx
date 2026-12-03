import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/current-user";
import { listProductCatalog } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { canSeeAll, hasPermission } from "@/lib/session";
import { writeAudit } from "@/lib/audit";

type SkuCycle = {
  _id: string;
  packUnits: number | null;
  unitsPerDay: number | null;
  daysPerBox: number;
  category: string;
  gift: boolean;
  components: { sku: string; quantity: number }[];
};
const categories = ["Liệu trình dài hạn", "Dùng theo đợt", "Mỹ phẩm"];

async function requireAdmin() {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "settings")) redirect("/");
  return user;
}

async function save(form: FormData) {
  "use server";
  const user = await requireAdmin();
  if (!hasDatabase()) redirect("/settings/sku-cycles?error=1");
  const sku = String(form.get("sku") || "").trim().toUpperCase();
  const fail = () => redirect(`/settings/sku-cycles?${new URLSearchParams({ sku, error: "1" })}`);
  const catalog = new Set((await listProductCatalog()).map(product => product.sku.trim().toUpperCase()));
  const packUnits = Number(form.get("packUnits")) || null;
  const unitsPerDay = Number(form.get("unitsPerDay")) || null;
  const daysPerBox = Number(form.get("daysPerBox")) || (packUnits && unitsPerDay ? packUnits / unitsPerDay : 0);
  const category = String(form.get("category") || "");
  const components = String(form.get("components") || "").split(/\r?\n/).filter(line => line.trim()).map(line => {
    const [code, count, ...extra] = line.split("=");
    return { sku: code.trim().toUpperCase(), quantity: extra.length ? NaN : Number(count) };
  });
  if (!catalog.has(sku) || !categories.includes(category) || !(daysPerBox > 0 && daysPerBox <= 3650) ||
      [packUnits, unitsPerDay].some(value => value !== null && (!Number.isFinite(value) || value <= 0 || value > 100000)) ||
      components.length > 30 || new Set(components.map(item => item.sku)).size !== components.length ||
      components.some(item => item.sku === sku || !catalog.has(item.sku) || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000)) fail();
  const collection = (await getDatabase()).collection<SkuCycle>("sku_usage_cycles");
  const configured = await collection.find({}, { projection: { components: 1 } }).toArray();
  if (configured.some(item => (components.some(line => line.sku === item._id) && item.components?.length) ||
      (components.length && item.components?.some(line => line.sku === sku)))) fail();
  const next = { packUnits, unitsPerDay, daysPerBox, category, gift: form.get("gift") === "on", components };
  const previous = await collection.findOneAndUpdate({ _id: sku }, { $set: next }, { upsert: true, returnDocument: "before" });
  await writeAudit(user, "update", "sku_usage_cycle", sku, previous, next);
  redirect(`/settings/sku-cycles?${new URLSearchParams({ sku, saved: "1" })}`);
}

export default async function SkuCycles({ searchParams }: { searchParams: Promise<{ sku?: string; saved?: string; error?: string }> }) {
  await requireAdmin();
  const [products, params] = await Promise.all([listProductCatalog(), searchParams]);
  const configured = hasDatabase() ? await (await getDatabase()).collection<SkuCycle>("sku_usage_cycles").find().toArray() : [];
  const rows = new Map(configured.map(row => [row._id, row]));
  const catalog = new Map(products.filter(item => item.sku?.trim()).map(item => [item.sku.trim().toUpperCase(), item.name]));
  const sku = params.sku && catalog.has(params.sku) ? params.sku : "";
  const current = sku ? rows.get(sku) : undefined;
  const missing = [...catalog.keys()].filter(code => !rows.has(code)).length;
  return <>
    <div className="page-heading"><h1>Chu kỳ sử dụng sản phẩm</h1><Link href="/settings">Về cài đặt</Link></div>
    <section className="panel list-panel">
      <div className="panel-head"><p>{missing}/{catalog.size} SKU trong danh mục chưa cấu hình chu kỳ.</p></div>
      {sku && <form className="entity-form panel-head" action={save} key={sku}>
        <h2>{catalog.get(sku)} · {sku}</h2><input type="hidden" name="sku" value={sku} />
        <label>Quy cách mỗi hộp<input name="packUnits" type="number" min="0.01" step="any" defaultValue={current?.packUnits ?? ""} /></label>
        <label>Số đơn vị dùng mỗi ngày<input name="unitsPerDay" type="number" min="0.01" step="any" defaultValue={current?.unitsPerDay ?? ""} /></label>
        <label>Số ngày dùng mỗi hộp<input name="daysPerBox" type="number" min="0.01" max="3650" step="any" defaultValue={current?.daysPerBox} placeholder="Tự tính nếu để trống" /></label>
        <label>Loại sản phẩm<select name="category" defaultValue={current?.category ?? ""} required><option value="">Chọn loại</option>
          {categories.map(category => <option key={category}>{category}</option>)}</select></label>
        <label><input name="gift" type="checkbox" defaultChecked={current?.gift} /> SKU quà tặng</label>
        <label>Thành phần combo, mỗi dòng một mã và số lượng theo dạng SKU=3<textarea name="components" maxLength={3000}
          defaultValue={current?.components.map(item => `${item.sku}=${item.quantity}`).join("\n")} /></label>
        <button className="primary-button">Lưu cấu hình</button>
      </form>}
      {params.saved && <p role="status">Đã lưu cấu hình SKU.</p>}
      {params.error && <p role="alert">Kiểm tra số ngày dùng, loại sản phẩm và mã SKU trong combo. Combo chỉ gồm các SKU sản phẩm riêng lẻ.</p>}
      <div className="table-wrap"><table>
        <thead><tr><th>SKU</th><th>Sản phẩm</th><th>Số ngày mỗi hộp</th><th>Thao tác</th></tr></thead>
        <tbody>{[...catalog].sort(([a], [b]) => a.localeCompare(b)).map(([code, name]) => <tr key={code}>
          <td>{code}</td><td>{name}</td><td>{rows.get(code)?.daysPerBox ?? "Chưa cấu hình"}</td>
          <td><Link href={`/settings/sku-cycles?sku=${encodeURIComponent(code)}`}>Cấu hình</Link></td>
        </tr>)}</tbody>
      </table></div>
    </section>
  </>;
}
