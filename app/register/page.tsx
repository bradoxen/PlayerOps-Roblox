"use client";

import { Suspense, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";

function RegisterForm() {
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("invite");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const response = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        ...(inviteToken ? { inviteToken } : {}),
      }),
    });
    if (response.ok) {
      window.location.href = "/dashboard";
      return;
    }
    const body = await response.json().catch(() => null);
    setError(body?.error ?? "Registration failed");
    setBusy(false);
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card rise">
        <div className="auth-brand">
          <span className="logo-mark lg" aria-hidden="true" />
          <h1 className="auth-mark">
            Player<span>Ops</span>
          </h1>
        </div>
        <p className="auth-sub">
          {inviteToken ? "Join workspace · support" : "Create account"}
        </p>
        <p className="hint" style={{ marginBottom: 20 }}>
          {inviteToken
            ? "You are registering with an invite as a SUPPORT user."
            : "The first registered user becomes the workspace OWNER. Everyone else needs an invite link."}
        </p>
        <form onSubmit={handleSubmit}>
          <div className="field">
            <label className="label" htmlFor="email">
              Email
            </label>
            <input
              id="email"
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="password">
              Password · min 8 characters
            </label>
            <input
              id="password"
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
            />
          </div>
          {error && <p className="error-text">{error}</p>}
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Creating account..." : "Create account"}
          </button>
        </form>
        <hr className="divider" />
        <p className="hint">
          Have an account? <a href="/login">Sign in</a>
        </p>
      </div>
    </div>
  );
}

export default function RegisterPage() {
  return (
    <Suspense>
      <RegisterForm />
    </Suspense>
  );
}
