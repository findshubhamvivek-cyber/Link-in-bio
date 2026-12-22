# Linklease

Clean-room TypeScript link-in-bio platform built with Next.js 16 (`standalone`), Tailwind CSS v4, Drizzle ORM + PostgreSQL 16, dual Redis 7 (`redis-queue` + `redis-cache`), BullMQ, Better Auth, tRPC v11, and Cloudflare R2 + Sharp WebP uploads.

See [docs/ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md](./docs/ARCHITECTURE_AND_IMPLEMENTATION_PLAN.md) for the full architecture and phased roadmap.

## Local Development

1. Copy `.env.example` to `.env` and fill in your credentials (`BETTER_AUTH_SECRET`, Cloudflare R2, Resend, Google OAuth, Turnstile, Google Web Risk).
2. Boot PostgreSQL 16 and both Redis instances:
   ```bash
   docker compose up -d postgres redis-queue redis-cache
   ```
3. Run migrations and seed reference data (`reserved_slugs`, `disposable_email_domains`, `feature_flags`):
   ```bash
   pnpm install
   pnpm run db:migrate
   pnpm run db:seed
   ```
4. Start the web app and BullMQ worker:
   ```bash
   pnpm run dev
   pnpm run worker
   ```

## Verification

```bash
pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run build
```
