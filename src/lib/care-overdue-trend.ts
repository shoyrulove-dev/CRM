import "server-only";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";

type Snapshot = { _id: string; counts: { owner: string; count: number }[] };
const collection = "care_overdue_snapshots";
const isWorkday = (day: string) => new Date(day).getUTCDay() !== 0;

export async function recordOverdueSnapshot(now = new Date()) {
  const day = reportDay(now.toISOString());
  if (!hasDatabase() || !isWorkday(day) || now < new Date(`${day}T17:00:00+07:00`)) return;
  const db = await getDatabase();
  const snapshots = db.collection<Snapshot>(collection);
  if (await snapshots.findOne({ _id: day }, { projection: { _id: 1 } })) return;
  const start = new Date(`${day}T00:00:00+07:00`).toISOString();
  const counts = await db.collection(collections.careTasks).aggregate<Snapshot["counts"][number]>([
    { $match: { owner: { $type: "string" }, status: { $in: ["due", "overdue"] },
      source: { $nin: ["birthday", "holiday"] }, occasion: { $exists: false },
      $or: [{ dueAt: { $regex: /^\d{4}-\d{2}-\d{2}$/, $lt: day } }, { dueAt: { $regex: /T/, $lt: start } }] } },
    { $group: { _id: "$owner", count: { $sum: 1 } } },
    { $project: { _id: 0, owner: "$_id", count: 1 } },
  ]).toArray();
  await snapshots.updateOne({ _id: day }, { $setOnInsert: { counts } }, { upsert: true });
}

export async function risingOverdueWorkload(day: string, owners: Set<unknown>) {
  const days: string[] = [];
  for (let offset = 0; days.length < 4; offset++) {
    const date = new Date(Date.parse(day) - offset * 86400000).toISOString().slice(0, 10);
    if (isWorkday(date)) days.unshift(date);
  }
  const records = await (await getDatabase()).collection<Snapshot>(collection)
    .find({ _id: { $in: days } }).sort({ _id: 1 }).toArray();
  if (records.length !== days.length) return [];
  const counts = records.map(row => new Map(row.counts.map(item => [item.owner, item.count])));
  return records.at(-1)!.counts.filter(item => owners.has(item.owner)).flatMap(item => {
    const trend = counts.map(row => row.get(item.owner) ?? 0);
    return trend.slice(1).every((count, index) => count > trend[index]) ? [{ owner: item.owner, trend }] : [];
  });
}
