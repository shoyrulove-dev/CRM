"use client";

import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { FormEvent, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { NichieiBrand } from "@/components/nichiei-brand";
import Link from "next/link";

const subscribeToHydration = () => () => {};
const browserReady = () => true;
const serverReady = () => false;

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const ready = useSyncExternalStore(subscribeToHydration, browserReady, serverReady);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError("");
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const result = await response.json();
    if (!response.ok) {
      setError(result.error || "Không thể đăng nhập.");
      setLoading(false);
      return;
    }
    const nextPath =
      new URLSearchParams(window.location.search).get("next") || "/";
    router.replace(result.user?.mustChangePassword ? "/change-password" : nextPath.startsWith("/") && !nextPath.startsWith("//") ? nextPath : "/");
    router.refresh();
  }

  return (
    <main className="login-page">
      <section className="login-brand">
        <div className="login-brand-inner">
          <div className="brand-lockup">
            <NichieiBrand />
          </div>
          <h1>
            Chăm sóc đúng lúc.
            <br />
            Gắn kết dài lâu.
          </h1>
          <p>
            Một nơi duy nhất để đội ngũ theo dõi khách hàng, lịch sử mua hàng và
            từng mốc chăm sóc quan trọng.
          </p>
          <div className="login-quote">
            <i>“</i>
            <p>
              CRM giúp chúng tôi không bỏ lỡ bất kỳ khách hàng nào cần được quan
              tâm.
            </p>
            <span>Đội ngũ Chăm sóc khách hàng Nichiei</span>
          </div>
        </div>
      </section>
      <section className="login-form-wrap">
        <form className="login-form" onSubmit={submit}>
          <div className="mobile-logo"><NichieiBrand compact /></div>
          <p className="eyebrow">CHÀO MỪNG TRỞ LẠI</p>
          <h2><span>Đăng nhập</span>{" "}<span>hệ thống</span></h2>
          <p className="form-note">Sử dụng tài khoản được cấp để tiếp tục.</p>
          <label>
            Email
            <div>
              <Mail size={17} />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="username"
                required
              />
            </div>
          </label>
          <div className="login-password-heading">
            <label htmlFor="login-password">Mật khẩu</label>
            <Link className="forgot-link" href="/reset-password">Quên mật khẩu?</Link>
          </div>
          <label className="login-password-field" htmlFor="login-password">
            <div>
              <LockKeyhole size={17} />
              <input
                id="login-password"
                type={visible ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                onClick={() => setVisible(!visible)}
                aria-label="Hiện mật khẩu"
              >
                {visible ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </label>
          {error && <p className="login-error">{error}</p>}
          <button className="login-submit" disabled={!ready || loading}>
            {loading ? "Đang đăng nhập..." : "Đăng nhập"}
            <ArrowRight size={17} />
          </button>
        </form>
      </section>
    </main>
  );
}
