import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/current-user";
import { canSeeAll } from "@/lib/session";
import { getDatabase } from "@/lib/mongodb";
import { collections } from "@/lib/data-store";
import { defaultCareAutomation } from "@/lib/care-automation-defaults";
import { reportDay } from "@/lib/report-filters";
import { lockCareAutomation } from "@/lib/care-automation-lock";
import { writeAudit } from "@/lib/audit";

async function preview() {
  const db = await getDatabase();
  const settings = { ...defaultCareAutomation, ...await db.collection(collections.settings).findOne({ id: "care_automation" }) };
  const sources = [
    ...(!settings.orders ? ["order-rule", "sku-cycle"] : []),
    ...(!settings.birthdays ? ["birthday"] : []),
    ...(!settings.holidays ? ["holiday"] : []),
  ];
  const now = new Date();
  const today = reportDay(now.toISOString());
  const through = reportDay(new Date(now.getTime() + 7 * 86400000).toISOString());
  const rows = sources.length ? await db.collection(collections.careTasks).find({
    source: { $in: sources }, deletedAt: { $exists: false },
    $or: [{ status: { $in: ["due", "overdue"] } }, { status: "paused", groupedInto: { $type: "string" } }],
  }, { projection: { _id: 0, id: 1, source: 1, status: 1, dueAt: 1, customer: 1, purpose: 1, owner: 1, groupedInto: 1 } })
    .sort({ dueAt: 1, id: 1 }).toArray() : [];
  const affected = rows.filter(row => {
    const day = typeof row.dueAt === "string" ? reportDay(row.dueAt) : "";
    return day && (day < today || day > through);
  });
  const revision = createHash("sha256").update(JSON.stringify([today, through, sources, affected])).digest("hex");
  return { db, revision, today, through, affected, kept: rows.length - affected.length };
}

export async function GET(request: NextRequest) {
  if (!canSeeAll(await getCurrentUser())) return NextResponse.json({ error: "Không có quyền." }, { status: 403 });
  const { revision, today, through, affected, kept } = await preview();
  const page = Math.min(Math.max(1, Math.ceil(affected.length / 25)), Math.max(1, Math.floor(Number(request.nextUrl.searchParams.get("page")) || 1)));
  return NextResponse.json({ revision, today, through, kept, page, total: affected.length, rows: affected.slice((page - 1) * 25, page * 25) });
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!canSeeAll(user) || user?.mustChangePassword) return NextResponse.json({ error: "Không có quyền." }, { status: 403 });
  const body = await request.json().catch(() => null);
  const db = await getDatabase();
  const release = await lockCareAutomation(db);
  if (!release) return NextResponse.json({ error: "CRM đang xử lý lịch tự động. Vui lòng thử lại sau ít phút." }, { status: 409 });
  try {
    const { revision, affected } = await preview();
    if (body?.revision !== revision) return NextResponse.json({ error: "Danh sách đã thay đổi. Vui lòng xem lại trước khi áp dụng." }, { status: 409 });
    const at = new Date().toISOString();
    await writeAudit(user, "preview_confirmed", "care_automation_pause", revision, null, { count: affected.length });
    let modified = 0;
    for (let i = 0; i < affected.length; i += 500) {
      const result = await db.collection(collections.careTasks).bulkWrite(affected.slice(i, i + 500).map(row => ({
        updateOne: {
          filter: { id: row.id, source: row.source, status: row.status, dueAt: row.dueAt,
            groupedInto: row.groupedInto ?? { $exists: false }, deletedAt: { $exists: false } },
          update: { $set: { status: "paused", pauseReason: "Đã tắt nguồn lịch tự động", updatedAt: at,
            automationPausedAt: at, automationPausedBy: user!.id, automationPauseRevision: revision },
            $unset: { groupedInto: "", groupedPurposes: "" } },
        },
      })));
      modified += result.modifiedCount;
    }
    await writeAudit(user, "apply", "care_automation_pause", revision, null, { modified });
    return NextResponse.json({ modified });
  } finally {
    await release();
  }
}
