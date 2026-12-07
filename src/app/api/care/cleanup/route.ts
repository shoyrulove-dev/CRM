import { NextResponse } from "next/server";
import { writeAudit } from "@/lib/audit";
import { previewCareCleanup } from "@/lib/care-cleanup-preview";
import { getCurrentUser } from "@/lib/current-user";
import { collections, reconcileCustomers } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { reportDay } from "@/lib/report-filters";
import { canApplyCareCleanup, canSeeAll } from "@/lib/session";
import { skuCareSettingsId } from "@/lib/sku-usage-cycle";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const approvalId = (revision: string) => `care_cleanup_${revision}`;

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user || !canSeeAll(user) || user.mustChangePassword) return fail("Bạn không có quyền duyệt phương án.", 403);
  if (!hasDatabase()) return fail("Cơ sở dữ liệu chưa sẵn sàng.", 503);
  const body = await request.json().catch(() => null);
  if (!body || !["approve", "apply"].includes(body.action) || typeof body.revision !== "string" || !/^[a-f0-9]{64}$/.test(body.revision))
    return fail("Yêu cầu dọn lịch không hợp lệ.", 400);
  if (body.action === "apply" && !canApplyCareCleanup(user)) return fail("Bạn chưa được cấp quyền áp dụng hàng loạt.", 403);
  const filters = { owner: String(body.owner || "").slice(0, 120), segment: String(body.segment || "").slice(0, 120) };
  const db = await getDatabase();
  const settings = db.collection(collections.settings);
  const id = approvalId(body.revision);
  const now = new Date();
  const lock = db.collection<{ _id: string; expiresAt: Date }>(collections.jobLocks);
  const lockId = "care-cleanup";
  if (body.action === "apply") {
    const claimed = await lock.findOneAndUpdate({ _id: lockId, expiresAt: { $lte: now } },
      { $set: { expiresAt: new Date(now.getTime() + 300_000) } }, { upsert: true, returnDocument: "after" })
      .catch(error => { if (error.code === 11000) return null; throw error; });
    if (!claimed) return fail("Đang áp dụng một phương án khác.", 409);
  }
  try {
    const preview = await previewCareCleanup(filters, now);
    if (!preview || preview.revision !== body.revision) return fail("Danh sách đã thay đổi. Hãy tải lại để duyệt phương án mới.", 409);
    if (body.action === "approve") {
      const approved = await settings.updateOne({ id }, { $setOnInsert: { id, filters, counts: preview.counts, approvedBy: user.name,
        approvedAt: now.toISOString(), note: typeof body.note === "string" ? body.note.trim().slice(0, 500) : "" } }, { upsert: true });
      if (approved.upsertedCount) await writeAudit(user, "approve", "care_cleanup", id, null, { filters, counts: preview.counts });
      return NextResponse.json({ ok: true });
    }

    const approval = await settings.findOne({ id, approvedAt: { $exists: true }, appliedAt: { $exists: false } });
    if (!approval) return fail("Phương án cần được duyệt trước khi áp dụng.", 409);
    const tasks = db.collection(collections.careTasks);
    const owners = await db.collection(collections.users).distinct("name", { role: { $in: ["care", "sales", "admin", "super_admin"] }, active: true, archivedAt: { $exists: false } });
    const holidays = new Set((await settings.findOne({ id: skuCareSettingsId }))?.holidays ?? []);
    const capacity = Number(body.capacity ?? 40);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 200) return fail("Giới hạn phải từ 1 đến 200 lịch/người/ngày.", 400);
    const loads = new Map<string, number>();
    const startOfToday = new Date(`${preview.today}T00:00:00+07:00`).toISOString();
    for await (const task of tasks.find({ status: { $in: ["due", "overdue", "done"] }, dueAt: { $gte: startOfToday } }, { projection: { dueAt: 1, owner: 1 } })) {
      const key = JSON.stringify([task.owner, reportDay(task.dueAt)]);
      loads.set(key, (loads.get(key) ?? 0) + 1);
    }
    const stats = { archived: 0, rescheduled: 0, skipped: 0 };
    const active = new Set(owners);
    for (const row of preview.changes) {
      if (row.action === "review") continue;
      const filter = { id: row.id, customerId: row.customerId, dueAt: row.dueAt, owner: row.currentOwner ?? null,
        status: { $in: ["due", "overdue"] } };
      const metadata = { cleanupRevision: body.revision, cleanupBy: user.id, cleanupPreviousDueAt: row.dueAt,
        updatedAt: now.toISOString(), scheduleCustomized: true };
      if (row.action === "archive") {
        const result = await tasks.updateOne(filter, { $set: { ...metadata, status: "paused", archivedAt: now.toISOString(), pauseReason: "Lưu trữ lịch quá hạn" } });
        if (result.modifiedCount) stats.archived++; else stats.skipped++;
        continue;
      }
      if (!active.has(row.owner)) { stats.skipped++; continue; }
      let date = Date.parse(preview.today) + 86_400_000;
      let day = new Date(date).toISOString().slice(0, 10);
      let key = JSON.stringify([row.owner, day]);
      while (new Date(date).getUTCDay() === 0 || holidays.has(day) || (loads.get(key) ?? 0) >= capacity) {
        date += 86_400_000;
        day = new Date(date).toISOString().slice(0, 10);
        key = JSON.stringify([row.owner, day]);
      }
      const result = await tasks.updateOne(filter, { $set: { ...metadata, status: "due", dueAt: `${day}T02:00:00.000Z` } });
      if (result.modifiedCount) { stats.rescheduled++; loads.set(key, (loads.get(key) ?? 0) + 1); }
      else stats.skipped++;
    }
    await settings.updateOne({ id }, { $set: { appliedAt: now.toISOString(), appliedBy: user.name, stats } });
    await writeAudit(user, "apply", "care_cleanup", id, { approvedBy: approval.approvedBy }, { ...stats, capacity });
    await reconcileCustomers();
    return NextResponse.json({ ok: true, stats });
  } finally {
    if (body.action === "apply") await lock.deleteOne({ _id: lockId, expiresAt: new Date(now.getTime() + 300_000) });
  }
}
