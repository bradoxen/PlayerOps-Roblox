# PlayerOps Deployment Runbook

Target: one small host (Railway / Render / Fly.io class) plus a managed
PostgreSQL on the same platform. The app is designed for a SINGLE instance:
rate limiting is in-process memory, so do not scale horizontally without
revisiting `lib/security/rateLimit.ts`.

## 1. Production environment checklist

| Variable | Value | Notes |
|----------|-------|-------|
| `DATABASE_URL` | from the managed PostgreSQL | Use the platform's internal/private connection string when offered. |
| `MASTER_KEY` | 32-byte base64, generated below | Encrypts Open Cloud API keys at rest. |
| `SESSION_SECRET` | 32-byte base64, generated below | Signs session cookies and confirmation tokens. Different value from MASTER_KEY. |
| `NODE_ENV` | `production` | Platforms usually set this; it also switches session cookies to `Secure` (HTTPS-only). |

Generate both secrets (run twice, keep the outputs separate):

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# or
openssl rand -base64 32
```

Storage rules:

- [ ] Secrets live ONLY in the platform's secret/env manager. Never in the repo, never in `.env` files that leave your machine.
- [ ] Keep an offline copy of `MASTER_KEY` in a password manager. **Losing it makes every stored Open Cloud key undecryptable** — recovery means every owner re-enters their key through the wizard.
- [ ] Leaking `MASTER_KEY` + a database dump exposes every connected game's key: rotate the leaked key at Roblox (Creator Dashboard), reconnect games, then rotate `MASTER_KEY`.
- [ ] `SESSION_SECRET` rotation logs everyone out and voids in-flight confirmation tokens; safe to do any time.
- [ ] HTTPS only: serve on the platform's TLS domain (or a custom domain with TLS). With `NODE_ENV=production` the session cookie is `Secure` + `httpOnly` + `SameSite=Lax`; there is no HTTP fallback to test.

## 2. Database and migrations

There is no committed migration yet (development ran without a live DB), so
the FIRST deploy starts with creating it locally:

```
# locally, pointing DATABASE_URL at a scratch/dev PostgreSQL:
npx prisma migrate dev --name init
git add prisma/migrations && git commit -m "Add initial migration"
```

Production then only ever runs:

```
npx prisma migrate deploy   # aka: npm run prisma:deploy
```

- [ ] `prisma/migrations/` committed
- [ ] Platform "release/pre-deploy" command set to `npx prisma migrate deploy`
- [ ] Platform's automatic PostgreSQL backups enabled (Backups are also the
      recovery path for the append-only AuditLog.)

## 3. Platform configuration

Build command:

```
npm ci && npx prisma generate && npm run build
```

Start command:

```
npm run start
```

Pre-deploy / release command (runs before the new version serves traffic):

```
npx prisma migrate deploy
```

Platform notes:

- **Railway**: add the PostgreSQL plugin; set the release command in service settings. Static outbound IPs require the Pro plan feature; otherwise see section 5 caveat.
- **Render**: use a Web Service + managed PostgreSQL. Render lists fixed outbound IPs under Service → Settings → Outbound IP addresses.
- **Fly.io**: `fly postgres create` + attach. Outbound traffic uses a shared pool unless you configure a static egress IP; check `fly ips list` and Fly's egress documentation.

## 4. Test-run step (the only "CI")

Before every deploy, from the commit you are about to ship:

```
npm run verify   # typecheck + full test suite + production build
```

- [ ] `verify` passes locally on the exact commit being deployed. Do not deploy on red.

## 5. Outbound IP for Open Cloud key restriction

Game owners are told (connect wizard, step 1) to IP-restrict their API keys.
They need this server's OUTBOUND (egress) IP:

1. After the first deploy, run this from inside the running instance
   (platform shell / one-off command):

   ```
   curl -s https://api.ipify.org
   ```

   Cross-check with the platform dashboard's documented outbound IPs
   (Render shows them; Railway/Fly depend on plan).

2. Record the IP(s) somewhere owners can see — the simplest place is to
   paste them into the connect wizard instructions text once known.

3. **Caveat**: on plans without a static egress IP, the address can change
   on redeploy or migration. Symptom: every Roblox call suddenly returns
   the `ROBLOX_KEY_FORBIDDEN` error. Fix: re-run step 1, owners update the
   key allowlist. If that is unacceptable, use a platform tier with static
   egress.

## 6. First boot

- [ ] Hit `/api/health` — expect `{"status":"ok",...}`.
- [ ] **Register the OWNER account immediately.** The first registered user
      becomes OWNER; until that happens, registration is open to anyone who
      finds the URL.
- [ ] Log in, connect a game through the wizard (validates key + encryption
      + Roblox egress in one step), run one player lookup, and check the
      audit log page shows the trail.
- [ ] Optional full drill on the test game: seed per `test-harness/SEEDING.md`,
      then run one restore + undo end-to-end. This also burns down the
      remaining `VERIFY.md` items (update endpoint shape, filters, ordering)
      against the real API.

## 7. Rate limits (already in the app)

In-memory, per instance: login 10/5min per IP, register 5/10min per IP,
re-auth 10/5min per user, restore prepare 15/min per user, restore execute
5/min per user. Restarts clear the counters. A reverse proxy limit in front
is still worthwhile defense-in-depth if the platform offers one.

## Out of scope (deliberate)

No monitoring stack, no CI pipeline beyond the `verify` step, no multi-
instance scaling, no CDN. Revisit after MVP.
