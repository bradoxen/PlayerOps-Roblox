"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

type Me = {
  user: { id: string; email: string; role: "OWNER" | "SUPPORT" };
};

const LINKS = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/players", label: "Player lookup" },
  { href: "/audit", label: "Audit log" },
];

const OWNER_LINKS = [
  { href: "/games/connect", label: "Connect a game" },
  { href: "/invites", label: "Invites" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    fetch("/api/auth/me").then(async (response) => {
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      setMe(await response.json());
    });
  }, []);

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <a className="wordmark" href="/dashboard">
          <span className="logo-mark" aria-hidden="true" />
          <span>
            Player<span>Ops</span>
          </span>
        </a>
        <div className="side-label">Console</div>
        {LINKS.map((link) => (
          <a
            key={link.href}
            href={link.href}
            className={`side-link${pathname === link.href ? " active" : ""}`}
          >
            {link.label}
          </a>
        ))}
        {me?.user.role === "OWNER" && (
          <>
            <div className="side-label">Owner</div>
            {OWNER_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className={`side-link${pathname === link.href ? " active" : ""}`}
              >
                {link.label}
              </a>
            ))}
          </>
        )}
        <div className="side-bottom">
          {me && (
            <div className="side-user">
              {me.user.email}
              <br />
              <span
                className={`badge ${me.user.role === "OWNER" ? "badge-blue" : "badge-green"}`}
                style={{ marginTop: 6, display: "inline-block" }}
              >
                {me.user.role}
              </span>
            </div>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={handleLogout}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
