import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/current-user";
import { collections, listProductCatalog } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { canSeeAll, hasPermission } from "@/lib/session";
import { writeAudit } from "@/lib/audit";
import { expandHolidayRanges } from "@/lib/care-holidays";
import { CareHolidayRanges } from "./care-holiday-ranges";
import { treatmentPlan, treatmentPlanStart } from "@/lib/sku-treatment-plan";

import { skuCareDefaults, skuCareSettingsId, skuCycleCollection, type SkuCycleConfig as SkuCycle } from "@/lib/sku-usage-cycle";
const categories = ["Liệu trình dài hạn", "Dùng theo đợt", "Mỹ phẩm"];
const channels = ["Zalo", "Gọi điện", "Facebook", "SMS", "Trực tiếp"];

async function requireAdmin() {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !canSeeAll(user) || !hasPermission(user, "settings")) redirect("/");
  return user;
}

async function saveHolidays(form: FormData) {
  "use server";
  const user = await requireAdmin();
  const holidays = expandHolidayRanges(form.getAll("holidayStart").map(String), form.getAll("holidayEnd").map(String));
  if (!hasDatabase() || !holidays) redirect("/settings/sku-cycles?holidays=error#care-holidays");
  const collection = (await getDatabase()).collection(collections.settings);
  const previous = await collection.findOneAndUpdate({ id: skuCareSettingsId }, { $set: { holidays } }, { upsert: true, returnDocument: "before" });
  await writeAudit(user, "update", skuCareSettingsId, skuCareSettingsId, { holidays: previous?.holidays }, { holidays });
  redirect("/settings/sku-cycles?holidays=saved#care-holidays");
}

async function saveSteps(form: FormData) {
  "use server";
  const user = await requireAdmin();
  if (!hasDatabase()) redirect("/settings/sku-cycles?steps=error#care-steps");
  const steps = skuCareDefaults.map(({ step }) => ({
    step,
    offset: Number(String(form.get(`${step}.offset`) ?? "").trim() || NaN),
    channel: String(form.get(`${step}.channel`) ?? ""),
    purpose: String(form.get(`${step}.purpose`) ?? "").trim(),
  }));
  if (steps.some(row => !Number.isInteger(row.offset) || Math.abs(row.offset) > 365 ||
      (row.step === "B3" ? row.offset > 0 : row.offset < 0) ||
      !channels.includes(row.channel) || !row.purpose || row.purpose.length > 200))
    redirect("/settings/sku-cycles?steps=error#care-steps");
  const collection = (await getDatabase()).collection(collections.settings);
  const previous = await collection.findOneAndUpdate({ id: skuCareSettingsId }, { $set: { steps } }, { upsert: true, returnDocument: "before" });
  await writeAudit(user, "update", skuCareSettingsId, skuCareSettingsId, { steps: previous?.steps }, { steps });
  redirect("/settings/sku-cycles?steps=saved#care-steps");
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
  const followUp = String(form.get("followUpDays") ?? "").trim();
  const followUpDays = followUp ? Number(followUp) : undefined;
  const gift = form.get("gift") === "on";
  const components = String(form.get("components") || "").split(/\r?\n/).filter(line => line.trim()).map(line => {
    const [code, count, ...extra] = line.split("=");
    return { sku: code.trim().toUpperCase(), quantity: extra.length ? NaN : Number(count) };
  });
  if (!catalog.has(sku) || (category && !categories.includes(category)) || !(daysPerBox > 0 && daysPerBox <= 3650 || gift && daysPerBox === 0) ||
      (followUpDays !== undefined && (!Number.isInteger(followUpDays) || followUpDays < 0 || followUpDays > 365)) ||
      [packUnits, unitsPerDay].some(value => value !== null && (!Number.isFinite(value) || value <= 0 || value > 100000)) ||
      components.length > 30 || new Set(components.map(item => item.sku)).size !== components.length ||
      components.some(item => item.sku === sku || !catalog.has(item.sku) || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000)) fail();
  const collection = (await getDatabase()).collection<SkuCycle>(skuCycleCollection);
  const configured = await collection.find({}, { projection: { components: 1 } }).toArray();
  if (configured.some(item => (components.some(line => line.sku === item._id) && item.components?.length) ||
      (components.length && item.components?.some(line => line.sku === sku)))) fail();
  const rawTreatment = String(form.get("treatmentFollowUps") ?? "").trim();
  const treatmentFollowUps = rawTreatment ? rawTreatment.split(",").map(value => Number(value.trim())) : undefined;
  const treatmentEndDay = Number(form.get("treatmentEndDay")) || undefined;
  const validOffset = (value: number) => Number.isInteger(value) && value >= 1 && value <= 3650;
  if ((treatmentFollowUps && (treatmentFollowUps.length > 30 || treatmentFollowUps.some(day => !validOffset(day) || (treatmentEndDay !== undefined && day >= treatmentEndDay)))) ||
      (treatmentEndDay !== undefined && !validOffset(treatmentEndDay))) redirect(`/settings/sku-cycles?sku=${encodeURIComponent(sku)}&error=1`);
  const next = { treatmentFollowUps: treatmentFollowUps ? [...new Set(treatmentFollowUps)].sort((a, b) => a - b) : null,
    treatmentEndDay: treatmentEndDay ?? null, packUnits, unitsPerDay, daysPerBox, category, gift, components };
  const previous = await collection.findOneAndUpdate({ _id: sku }, followUpDays === undefined
    ? { $set: next, $unset: { followUpDays: "" } } : { $set: { ...next, followUpDays } }, { upsert: true, returnDocument: "before" });
  await writeAudit(user, "update", "sku_usage_cycle", sku, previous, { ...next, followUpDays });
  redirect(`/settings/sku-cycles?${new URLSearchParams({ sku, saved: "1" })}`);
}

export default async function SkuCycles({ searchParams }: { searchParams: Promise<{ sku?: string; saved?: string; error?: string; steps?: string; holidays?: string }> }) {
  await requireAdmin();
  const [products, params] = await Promise.all([listProductCatalog(), searchParams]);
  const configured = hasDatabase() ? await (await getDatabase()).collection<SkuCycle>(skuCycleCollection).find().toArray() : [];
  const rows = new Map(configured.map(row => [row._id, row]));
  const catalog = new Map(products.filter(item => item.sku?.trim()).map(item => [item.sku.trim().toUpperCase(), item.name]));
  const sku = params.sku && catalog.has(params.sku) ? params.sku : "";
  const current = sku ? rows.get(sku) : undefined;
  const missing = [...catalog.keys()].filter(code => !rows.has(code)).length;
  const settings = hasDatabase() ? await (await getDatabase()).collection(collections.settings).findOne({ id: skuCareSettingsId }) : null;
  const steps: typeof skuCareDefaults = settings?.steps ?? skuCareDefaults;
  const referenceDay = "2026-01-01";
  const dayMs = 86_400_000;
  const milestones = new Map([...rows].filter(([, config]) => config.daysPerBox > 0).map(([code, config]) => {
    const endsOn = new Date(Date.parse(referenceDay) + Math.ceil(config.daysPerBox) * dayMs).toISOString().slice(0, 10);
    const plan = treatmentPlan(code, referenceDay, endsOn, 1, false, false, config);
    return [code, plan.map(step => ({ ...step, offset: (Date.parse(step.day) - Date.parse(referenceDay)) / dayMs }))] as const;
  }));
  const offsets = [...new Set([...milestones.values()].flatMap(plan => plan.map(step => step.offset)))].sort((a, b) => a - b);
  return <>
    <div className="page-heading"><h1>Chu kỳ sử dụng sản phẩm</h1><Link href="/settings">Về cài đặt</Link></div>
    <section className="panel list-panel">
      <div className="panel-head"><div><h2>Thời gian nhắc hẹn cho 1 hộp</h2>
        <p>Áp dụng cho đơn từ {treatmentPlanStart}. Mốc tính từ ngày bắt đầu liệu trình. POS, Ahamove và nhà vận chuyển Khác tính từ ngày mua. Các đơn giao khác cộng 3 ngày.</p>
        <p>Bảng dùng trường hợp mua lần đầu, chưa dời lịch hoặc điều chỉnh ngày dùng thực tế.</p></div></div>
      <div className="table-wrap"><table className="sku-cycle-table">
        <thead><tr><th>Mốc</th><th>Đang dùng tiếp / Cần theo dõi</th><th>Hết liệu trình</th><th>Mục tiêu chăm sóc</th></tr></thead>
        <tbody>{offsets.map(offset => {
          const entries = [...milestones].flatMap(([code, plan]) => plan.filter(step => step.offset === offset).map(step => ({ code, ...step })));
          const links = (end: boolean) => entries.filter(item => (item.step === "B3") === end).map(item =>
            <Link key={item.code} href={`/settings/sku-cycles?sku=${encodeURIComponent(item.code)}#sku-config`}>{item.code} </Link>);
          return <tr key={offset}><th scope="row">Sau {offset} ngày</th><td data-label="Đang dùng tiếp / Cần theo dõi">{links(false)}</td><td data-label="Hết liệu trình">{links(true)}</td>
            <td data-label="Mục tiêu chăm sóc">{[...new Set(entries.map(item => item.purpose))].join(" · ")}</td></tr>;
        })}</tbody>
      </table></div>
    </section>
    <details className="panel list-panel" id="care-steps" open={params.steps || params.holidays ? true : undefined}>
      <summary className="panel-head">Kịch bản chăm sóc B1–B5</summary>
      <form id="care-holidays" action={saveHolidays} className="entity-form sku-cycle-form">
        <CareHolidayRanges days={settings?.holidays ?? []} />
        {params.holidays === "saved" && <p role="status">Đã lưu ngày nghỉ.</p>}
        {params.holidays === "error" && <p role="alert">Kiểm tra thứ tự các ngày và giới hạn 120 ngày nghỉ.</p>}
        <footer><button className="primary-button">Lưu ngày nghỉ</button></footer>
      </form>
      <form action={saveSteps} className="entity-form sku-cycle-form care-step-form">
        <h3>Mốc liên hệ B1–B5</h3>
        <p>Nhập 0 để liên hệ đúng ngày mốc. Với B3, nhập số âm để nhắc trước ngày dự kiến dùng hết.</p>
        {steps.map(row => <fieldset className="form-grid" key={row.step}><legend>{row.step}</legend>
          <label>{row.step === "B1" || row.step === "B2" ? "Số ngày sau giao dự kiến" : row.step === "B3" ? "Số ngày so với ngày dự kiến dùng hết" : "Số ngày sau ngày dự kiến dùng hết"}<input name={`${row.step}.offset`} type="number" min={row.step === "B3" ? -365 : 0}
            max={row.step === "B3" ? 0 : 365} defaultValue={row.offset} required /></label>
          <label>Kênh<select name={`${row.step}.channel`} defaultValue={row.channel}>{channels.map(channel => <option key={channel}>{channel}</option>)}</select></label>
          <label>Nội dung<textarea name={`${row.step}.purpose`} defaultValue={row.purpose} rows={3} maxLength={200} required /></label>
        </fieldset>)}
        {params.steps === "saved" && <p role="status">Đã lưu kịch bản xem trước.</p>}
        {params.steps === "error" && <p role="alert">Kiểm tra số ngày, kênh và nội dung từng bước.</p>}
        <div><button className="primary-button">Lưu mốc liên hệ</button></div>
      </form>
    </details>
    <section className="panel list-panel">
      <div className="panel-head"><p>{missing}/{catalog.size} SKU trong danh mục chưa cấu hình chu kỳ.</p></div>
      {sku && <form id="sku-config" className="entity-form sku-cycle-form" action={save} key={sku}>
        <h2>{catalog.get(sku)} · {sku}</h2><input type="hidden" name="sku" value={sku} />
        <div className="form-grid">
        <label>Quy cách mỗi hộp<input name="packUnits" type="number" min="0.01" step="any" defaultValue={current?.packUnits ?? ""} /></label>
        <label>Số đơn vị dùng mỗi ngày<input name="unitsPerDay" type="number" min="0.01" step="any" defaultValue={current?.unitsPerDay ?? ""} /></label>
        <label>Số ngày dùng mỗi hộp<input name="daysPerBox" type="number" min="0.01" max="3650" step="any" defaultValue={current?.daysPerBox} placeholder="Tự tính nếu để trống" /></label>
        <label>Loại sản phẩm<select name="category" defaultValue={current?.category ?? ""}><option value="">Chưa xác nhận</option>
          {categories.map(category => <option key={category}>{category}</option>)}</select></label>
        <label><input name="gift" type="checkbox" defaultChecked={current?.gift} /> SKU quà tặng</label>
        <label>Mốc theo dõi theo liệu trình (ngày)<input name="treatmentFollowUps" defaultValue={current?.treatmentFollowUps?.join(", ")}
          placeholder="Ví dụ 14, 28. Để trống dùng mốc mặc định" /></label>
        <label>Mốc nhắc hết liệu trình 1 hộp (ngày)<input name="treatmentEndDay" type="number" min="1" max="3650"
          defaultValue={current?.treatmentEndDay ?? undefined} placeholder="Để trống dùng mốc mặc định" /></label>
        <label>Hỏi thăm B2 sau giao (lịch cũ)<input name="followUpDays" type="number" min="0" max="365" defaultValue={current?.followUpDays} placeholder="Dùng số ngày chung nếu để trống" /></label>
        <label className="full">Thành phần combo, mỗi dòng một mã và số lượng theo dạng SKU=3<textarea name="components" maxLength={3000}
          defaultValue={current?.components?.map(item => `${item.sku}=${item.quantity}`).join("\n")} /></label>
        </div>
        <footer><button className="primary-button">Lưu cấu hình</button></footer>
      </form>}
      {params.saved && <p role="status">Đã lưu cấu hình SKU.</p>}
      {params.error && <p role="alert">Kiểm tra số ngày dùng, loại sản phẩm và mã SKU trong combo. Combo chỉ gồm các SKU sản phẩm riêng lẻ.</p>}
      <div className="table-wrap"><table className="sku-cycle-table">
        <thead><tr><th>SKU</th><th>Sản phẩm</th><th>Số ngày mỗi hộp</th><th>Thao tác</th></tr></thead>
        <tbody>{[...catalog].sort(([a], [b]) => a.localeCompare(b)).map(([code, name]) => <tr key={code}>
          <td data-label="SKU">{code}</td><td data-label="Sản phẩm">{name}</td><td data-label="Số ngày mỗi hộp">{rows.get(code)?.daysPerBox || (rows.get(code)?.gift ? "Quà tặng · không có chu kỳ" : "Chưa cấu hình")}</td>
          <td><Link href={`/settings/sku-cycles?sku=${encodeURIComponent(code)}#sku-config`}>Cấu hình</Link></td>
        </tr>)}</tbody>
      </table></div>
    </section>
  </>;
}
