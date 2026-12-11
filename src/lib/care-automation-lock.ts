import type { Db } from "mongodb";
import { collections } from "./data-store";

export async function lockCareAutomation(db: Db) {
  const now = new Date();
  const locks = db.collection(collections.jobLocks);
  const lockId = "care-scheduler" as never;
  const lock = await locks.findOneAndUpdate(
    { _id: lockId, $or: [{ expiresAt: { $lte: now } }, { expiresAt: { $exists: false } }] },
    { $set: { expiresAt: new Date(now.getTime() + 4 * 60_000), acquiredAt: now } },
    { upsert: true, returnDocument: "after" },
  ).catch(error => {
    if (error?.code === 11000) return null;
    throw error;
  });
  return lock ? () => locks.deleteOne({ _id: lockId, acquiredAt: now }) : null;
}
