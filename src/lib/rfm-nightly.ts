import "server-only";
import { randomUUID } from "node:crypto";
import { getCustomerReport } from "./customer-report-data";
import { collections } from "./data-store";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";

export async function refreshSavedRfmGroups(now = new Date()) {
  if (!hasDatabase()) return;
  const day = reportDay(now.toISOString());
  if (now < new Date(`${day}T02:00:00+07:00`)) return;
  const db = await getDatabase();
  const runs = db.collection<{ _id: string; day?: string; token?: string; lockedUntil?: Date }>("scheduled_runs");
  const id = "rfm-nightly";
  const token = randomUUID();
  try {
    await runs.updateOne({ _id: id, day: { $ne: day }, $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lte: now } }] },
      { $set: { token, lockedUntil: new Date(now.getTime() + 600000) } }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return;
    throw error;
  }
  try {
    const customers = db.collection(collections.customers);
    const enrolled = await customers.find({ rfmGroup: { $type: "string", $ne: "" } }, { projection: { id: 1, rfmGroup: 1 } }).toArray();
    if (enrolled.length) {
      const report = await getCustomerReport("sales-rfm", { from: "2000-01-01", to: day, owner: "", product: "", customer: "", unit: "month" }, null);
      const groups = new Map(report.rows.map(row => [String(row[0]), row.at(-1)]));
      const updates = enrolled.flatMap(customer => {
        const group = groups.get(customer.id);
        if (typeof group !== "string" || group === "Chờ đánh giá theo chu kỳ SKU" || customer.rfmGroup === group) return [];
        return [{ updateOne: { filter: { _id: customer._id, rfmGroup: customer.rfmGroup },
          update: { $set: { rfmGroup: group, rfmRecordedOn: day } } } }];
      });
      if (updates.length) await customers.bulkWrite(updates, { ordered: false });
    }
    await runs.updateOne({ _id: id, token }, { $set: { day }, $unset: { lockedUntil: "", token: "" } });
  } catch (error) {
    await runs.updateOne({ _id: id, token }, { $unset: { lockedUntil: "", token: "" } });
    throw error;
  }
}
