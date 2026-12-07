import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/current-user";
import { collections } from "@/lib/data-store";
import { getDatabase, hasDatabase } from "@/lib/mongodb";
import { canSeeAll, hasPermission } from "@/lib/session";
import { reportDay } from "@/lib/report-filters";
import { risingOverdueWorkload } from "@/lib/care-overdue-trend";
import { careOccasionName, isCareOccasion, occasionSources } from "@/lib/care-occasion";
import type { CareTask } from "@/lib/types";
import { rollingCareQueue } from "@/lib/care-queue";
export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || (!hasPermission(user, "care") && !hasPermission(user, "tickets")))
    return NextResponse.json(
      { error: "Không có quyền xem thông báo." },
      { status: 403 },
    );
  if (!hasDatabase()) return NextResponse.json({ data: [], unread: 0 });
  const db = await getDatabase(),
    now = new Date(),
    tomorrow = new Date(now.getTime() + 86400000).toISOString();
  const filter = {
    status: { $in: ["due", "overdue"] as const },
    deletedAt: { $exists: false },
    ...(canSeeAll(user) ? {} : { owner: user.name }),
  };
  const tasks = hasPermission(user, "care") ? await db
    .collection<CareTask>(collections.careTasks)
    .aggregate<CareTask>([
      { $match: { ...filter, $or: [
        { source: { $nin: occasionSources }, occasion: { $exists: false } },
        { dueAt: { $gt: new Date(now.getTime() - 86400000).toISOString() } },
      ] } },
      ...rollingCareQueue(new Date(`${reportDay(now.toISOString())}T00:00:00+07:00`).toISOString()),
      { $match: { dueAt: { $lte: tomorrow } } }, { $sort: { dueAt: 1, id: 1 } }, { $limit: 20 },
      { $project: { _id: 0, id: 1, customer: 1, purpose: 1, dueAt: 1, status: 1, source: 1, occasion: 1 } },
    ])
    .toArray() : [];
  const recipient = hasPermission(user, "tickets") && await db.collection(collections.settings).findOne({
    id: "health_alert_recipients", userIds: user.id,
  });
  const cases = recipient ? await db.collection(collections.tickets).find({
    "health.sku": { $type: "string" }, ...(canSeeAll(user) ? {} : { owner: user.name }),
  }, { projection: { _id: 0, id: 1, createdAt: 1 } }).sort({ createdAt: -1, id: -1 }).limit(20).toArray() : [];
  const alerts = cases.map(item => ({
    id: `health:${item.id}`, customer: item.id, purpose: "Có phiếu liên quan sức khỏe",
    dueAt: item.createdAt, category: "Sức khỏe", href: "/tickets",
  }));
  const day = reportDay(now.toISOString());
  const reviewAt = new Date(`${day}T17:00:00+07:00`);
  if (canSeeAll(user) && hasPermission(user, "care")) {
    const start = new Date(`${day}T00:00:00+07:00`).toISOString();
    const assignments = await db.collection(collections.auditLogs).countDocuments({
      action: "assign", entity: "customer", "after.reason": "sku-care-round-robin", createdAt: { $gte: start },
    });
    if (assignments) alerts.push({ id: `care-assignments:${day}:${assignments}`, customer: "Chia khách chăm sóc tự động",
      purpose: `Đã chia ${assignments} khách chưa phân công trong ngày.`, dueAt: now.toISOString(), category: "Quản lý", href: "/care" });
  }
  if (canSeeAll(user) && hasPermission(user, "care") && now >= reviewAt && reviewAt.getUTCDay() !== 0) {
    const start = new Date(`${day}T00:00:00+07:00`).toISOString();
    const end = new Date(Date.parse(start) + 86_400_000).toISOString();
    const [due, employees, activeNames] = await Promise.all([
      db.collection(collections.careTasks).aggregate<{ _id: string | null; count: number }>([
        { $match: { status: { $in: ["due", "overdue"] }, source: { $nin: occasionSources }, occasion: { $exists: false },
          $or: [{ dueAt: day }, { dueAt: { $gte: start, $lt: end, $regex: /T/ } }] } },
        { $group: { _id: "$owner", count: { $sum: 1 } } },
      ]).toArray(),
      db.collection(collections.careActivities).distinct("employee", {
        $or: [{ occurredAt: day }, { occurredAt: { $gte: start, $lte: now.toISOString(), $regex: /T/ } }],
      }),
      db.collection(collections.users).distinct("name", { active: true, archivedAt: { $exists: false } }),
    ]);
    const recorded = new Set(employees);
    const active = new Set(activeNames);
    const rising = await risingOverdueWorkload(day, active);
    if (rising.length) alerts.push({
      id: `care-review:${day}:rising-overdue`, customer: "Lịch quá hạn tăng 3 ngày làm việc liên tiếp",
      purpose: rising.map(item => `${item.owner} (${item.trend.join(" → ")})`).join(", "),
      dueAt: reviewAt.toISOString(), category: "Quản lý", href: "/care?status=overdue",
    });
    const missing = due.filter(row => row._id && active.has(row._id) && !recorded.has(row._id));
    const unassigned = due.filter(row => !row._id || row._id === "Chưa phân công").reduce((sum, row) => sum + row.count, 0);
    if (missing.length) alerts.push({
      id: `care-review:${day}:missing-logs`, customer: "Kiểm tra nhật ký chăm sóc",
      purpose: missing.map(row => `${row._id} (${row.count} lịch)`).join(", ") + " chưa ghi nhật ký hôm nay.",
      dueAt: reviewAt.toISOString(), category: "Quản lý", href: `/care?date=${day}`,
    });
    if (unassigned) alerts.push({
      id: `care-review:${day}:unassigned`, customer: "Lịch chưa phân công",
      purpose: `Có ${unassigned} lịch đến hạn hôm nay chưa có người phụ trách.`,
      dueAt: reviewAt.toISOString(), category: "Quản lý", href: `/care?date=${day}&owner=${encodeURIComponent("Chưa phân công")}`,
    });
  }
  const reads = new Set(
    (
      await db
        .collection(collections.notificationReads)
        .find({
          userId: user.id,
          taskId: { $in: [...tasks.map(item => item.id), ...alerts.map(item => item.id)] },
        })
        .toArray()
    ).map((item) => item.taskId),
  );
  const data = tasks.map((item) => ({
    ...item,
    read: reads.has(item.id),
    category:
      isCareOccasion(item)
        ? careOccasionName(item)
          : item.status === "overdue" || item.dueAt < now.toISOString()
            ? "Quá hạn"
            : "Hôm nay",
  }));
  return NextResponse.json({
    data: [...alerts.map(item => ({ ...item, read: reads.has(item.id) })), ...data],
    unread: alerts.filter(item => !reads.has(item.id)).length + data.filter(item => !item.read).length,
  });
}
export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasDatabase())
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null),
    ids: string[] = Array.isArray(body?.ids)
      ? body.ids.slice(0, 50).map(String)
      : [];
  if (ids.length)
    await (await getDatabase())
      .collection(collections.notificationReads)
      .bulkWrite(
        ids.map((taskId) => ({
          updateOne: {
            filter: { userId: user.id, taskId },
            update: { $set: { readAt: new Date().toISOString() } },
            upsert: true,
          },
        })),
      );
  return NextResponse.json({ ok: true });
}
