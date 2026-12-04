import { NextRequest, NextResponse } from "next/server";
import { isInternalOrAdminRequest } from "@/lib/internal-auth";
import { runScheduler } from "@/lib/scheduler";
import { sendHealthAlertDigest } from "@/lib/health-alert-digest";
import { recordOverdueSnapshot } from "@/lib/care-overdue-trend";
import { refreshSavedRfmGroups } from "@/lib/rfm-nightly";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!(await isInternalOrAdminRequest(request)))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const [result] = await Promise.all([
      runScheduler(),
      sendHealthAlertDigest().catch(() => console.error("Health digest delivery failed")),
      recordOverdueSnapshot().catch(() => console.error("Care overdue snapshot failed")),
      refreshSavedRfmGroups().catch(() => console.error("RFM nightly refresh failed")),
    ]);
    return NextResponse.json({
      ok: true,
      ...result,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Scheduler failed",
      },
      { status: 500 },
    );
  }
}

export async function GET(request: NextRequest) {
  return POST(request);
}
