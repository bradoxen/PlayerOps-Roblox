# PlayerOps

Web app for Roblox game owners and their support staff to safely restore player save data via Roblox Open Cloud DataStore APIs. See [CLAUDE.md](CLAUDE.md) for the architecture and security rules that govern all development.

## Status

See [PROGRESS.md](PROGRESS.md) for the full build log. Done: foundation (schema, secret encryption, redacting logger, health check) and auth (argon2id email+password, signed sessions, OWNER/SUPPORT roles, invite links). No Roblox client yet.

## Requirements

- Node.js 18.18+ (20+ recommended)
- PostgreSQL 14+

## Setup

1. Install dependencies:

   ```
   npm install
   ```

2. Create your env file:

   ```
   copy .env.example .env        # Windows
   cp .env.example .env          # macOS/Linux
   ```

   Set `DATABASE_URL` to your PostgreSQL instance and generate `MASTER_KEY` and `SESSION_SECRET` (run twice, use different values):

   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

   `MASTER_KEY` encrypts Open Cloud API keys at rest. Losing it makes stored keys unrecoverable; leaking it exposes every connected game. `SESSION_SECRET` signs session cookies. Keep both out of version control.

3. Create the database schema:

   ```
   npx prisma migrate dev --name init
   ```

4. Run the dev server:

   ```
   npm run dev
   ```

   Verify: http://localhost:3000/api/health returns `{"status":"ok",...}`.

## Deployment

See [DEPLOY.md](DEPLOY.md) for the production runbook: env checklist, migrations, platform setup, and the outbound-IP step for key restriction.

## Tests

```
npm test
```

Covers secret encryption round-trip, tamper detection, wrong-key failure, and logger redaction of API keys and sensitive headers.

## Project layout

```
app/                 Next.js App Router (route handlers only, no business logic)
lib/security/        Encryption for secrets at rest
lib/logger.ts        JSON logger with API-key redaction
prisma/              Database schema
test-harness/        Roblox place scripts for generating test DataStore data
```
