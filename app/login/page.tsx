"use client";

import { useState, type FormEvent } from "react";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (response.ok) {
      window.location.href = "/dashboard";
      return;
    }
    const body = await response.json().catch(() => null);
    setError(body?.error ?? "Login failed");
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
        <p className="auth-sub">Restore console · sign in</p>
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
              Password
            </label>
            <input
              id="password"
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          {error && <p className="error-text">{error}</p>}
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Signing in..." : "Sign in"}
          </button>
        </form>
        <hr className="divider" />
        <p className="hint">
          No account? <a href="/register">Register</a>
        </p>
      </div>
    </div>
  );
}
