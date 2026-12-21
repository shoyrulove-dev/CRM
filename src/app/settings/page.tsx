import { redirect } from "next/navigation";
import Link from "next/link";
import { IntegrationSettings } from "@/components/integration-settings";
import { getCurrentUser } from "@/lib/current-user";
import { configStatus, getIntegrationConfig } from "@/lib/integration-config";
import { hasDatabase } from "@/lib/mongodb";
import { getHaravanSyncStatus } from "@/lib/haravan-sync";
import { headers } from "next/headers";
import { EmailSettings } from "@/components/email-settings";
import { getHaravanLoyaltyStatus } from "@/lib/haravan-loyalty-sync";
export const dynamic = "force-dynamic";
export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user || user.mustChangePassword || !["admin", "super_admin"].includes(user.role)) redirect("/");
  if (user.role === "admin") return (
    <section className="panel list-panel">
      <div className="panel-head">
        <div><h1>Cài đặt</h1><p>Quản lý mốc theo dõi và nhắc hết liệu trình theo mã sản phẩm.</p></div>
        <Link className="secondary-button" href="/settings/sku-cycles">Chu kỳ sử dụng sản phẩm</Link>
      </div>
    </section>
  );
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") || requestHeaders.get("host") || "localhost:3000";
  const protocol = requestHeaders.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https");
  const c = await getIntegrationConfig(),
    status = configStatus(c),
    initial = {
      webhookUrl: `${process.env.APP_URL || `${protocol}://${host}`}/api/webhooks/haravan`,
      haravanShop: c.haravanShop || "",
      r2Endpoint: c.r2Endpoint || "",
      r2Bucket: c.r2Bucket || "",
      r2AccessKeyId: c.r2AccessKeyId ? `••••${c.r2AccessKeyId.slice(-4)}` : "",
      hasHaravanToken: Boolean(c.haravanAccessToken),
      hasWebhookSecret: Boolean(c.haravanWebhookSecret),
      hasR2Secret: Boolean(c.r2SecretAccessKey),
      status,
      sync: await getHaravanSyncStatus(),
      loyalty: await getHaravanLoyaltyStatus(),
    };
  return (
    <>
      <div className="page-heading compact">
        <div>
          <p className="eyebrow">CẤU HÌNH HỆ THỐNG</p>
          <h1>Cài đặt kết nối</h1>
          <Link href="/settings/sku-cycles">Chu kỳ sử dụng sản phẩm</Link>
          <p>Quản lý nơi lưu dữ liệu, Haravan và sao lưu Cloudflare R2.</p>
        </div>
      </div>
      <IntegrationSettings initial={initial} dataReady={hasDatabase()} />
      <EmailSettings configured={Boolean(c.resendApiKey)} from={c.emailFrom || ""} testTo={c.emailTestTo || ""} />
    </>
  );
}
