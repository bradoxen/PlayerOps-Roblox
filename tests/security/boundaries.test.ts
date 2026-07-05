import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Static guardrails from the Phase 9 security review: these fail the build
 * if a future change violates a CLAUDE.md boundary, regardless of whether
 * anyone remembered to write a behavioral test.
 */

const ROOT = process.cwd();

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts")) {
      files.push(full);
    }
  }
  return files;
}

function rel(file: string): string {
  return path.relative(ROOT, file).replace(/\\/g, "/");
}

const sourceFiles = [
  ...walk(path.join(ROOT, "lib")),
  ...walk(path.join(ROOT, "app")),
  ...walk(path.join(ROOT, "components")),
];

function filesContaining(needle: string): string[] {
  return sourceFiles
    .filter((file) => readFileSync(file, "utf8").includes(needle))
    .map(rel);
}

describe("architecture boundaries (static)", () => {
  it("only lib/roblox talks to apis.roblox.com", () => {
    const offenders = filesContaining("apis.roblox.com").filter(
      (file) => !file.startsWith("lib/roblox/")
    );
    expect(offenders).toEqual([]);
  });

  it("only lib/roblox talks to users.roblox.com", () => {
    const offenders = filesContaining("users.roblox.com").filter(
      (file) => !file.startsWith("lib/roblox/")
    );
    expect(offenders).toEqual([]);
  });

  it("updateEntry is only called from the restore service", () => {
    const callers = filesContaining(".updateEntry(");
    expect(callers).toEqual(["lib/services/restore.ts"]);
  });

  it("decryptSecret is used only by lib/roblox/factory and defined in crypto", () => {
    const users = filesContaining("decryptSecret(").sort();
    expect(users).toEqual(["lib/roblox/factory.ts", "lib/security/crypto.ts"]);
  });

  it("every API route enforces auth except the public allowlist", () => {
    const publicRoutes = new Set([
      "app/api/health/route.ts",
      "app/api/auth/register/route.ts",
      "app/api/auth/login/route.ts",
      "app/api/auth/logout/route.ts",
    ]);
    const routeFiles = sourceFiles
      .map(rel)
      .filter((file) => file.startsWith("app/api/") && file.endsWith("route.ts"));
    expect(routeFiles.length).toBeGreaterThan(10);

    const unguarded = routeFiles.filter((file) => {
      if (publicRoutes.has(file)) {
        return false;
      }
      const content = readFileSync(path.join(ROOT, file), "utf8");
      return (
        !content.includes("requireAuth(") && !content.includes("requireRole(")
      );
    });
    expect(unguarded).toEqual([]);
  });
});
