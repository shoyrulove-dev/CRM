import "server-only";
import { collections } from "./data-store";
import { sendEmail } from "./email";
import { getDatabase, hasDatabase } from "./mongodb";
import { reportDay } from "./report-filters";

export async function sendHealthAlertDigest(now = new Date()) {
  if (!hasDatabase()) return;
  const today = reportDay(now.toISOString());
  const todayCutoff = new Date(`${today}T17:00:00+07:00`);
  // If the scheduler was unavailable at the cutoff, retry that window the next morning.
  const cutoff = now >= todayCutoff ? todayCutoff : new Date(todayCutoff.getTime() - 86400000);
  const day = reportDay(cutoff.toISOString());
  const db = await getDatabase();
  const settings = await db.collection(collections.settings).findOne({ id: "health_alert_recipients" });
  const ids = Array.isArray(settings?.emailUserIds) ? settings.emailUserIds : [];
  if (!ids.length) return;
  const cases = await db.collection(collections.tickets).find({
    "health.sku": { $type: "string" },
    createdAt: { $gte: new Date(cutoff.getTime() - 86400000).toISOString(), $lt: cutoff.toISOString() },
  }, { projection: { _id: 0, id: 1 } }).sort({ createdAt: 1, id: 1 }).toArray();
  if (!cases.length) return;
  const recipients = await db.collection(collections.users).find({
    id: { $in: ids }, role: { $in: ["admin", "super_admin"] }, active: true,
    archivedAt: { $exists: false }, email: { $type: "string" },
  }, { projection: { id: 1, email: 1 } }).toArray();
  const deliveries = db.collection<{ _id: string; sentAt: Date }>("health_digest_deliveries");
  const base = (process.env.APP_URL || "https://crm.nichieiasia.com").replace(/\/$/, "");
  for (const user of recipients) {
    const key = `crm-health-digest/${day}/${user.id}`;
    if (!user.email.trim() || await deliveries.findOne({ _id: key })) continue;
    await sendEmail(user.email, `Nichiei CRM — Tổng hợp phiếu sức khỏe ${day}`,
      `Có ${cases.length} phiếu sức khỏe mới trong kỳ tổng hợp đến 17:00 giờ Việt Nam.\n\n${cases.map(item => item.id).join("\n")}\n\nĐăng nhập CRM để xem chi tiết.\n${base}/tickets`, key);
    await deliveries.updateOne({ _id: key }, { $setOnInsert: { sentAt: new Date() } }, { upsert: true });
  }
}
