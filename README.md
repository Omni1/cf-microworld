# cf-microworld

Cloud-only NPC microworld running on Cloudflare Workers + Cron Triggers + D1 inside Free tier limits.

## Architecture
- **Layer 0 (`src/protocol.ts`, `migrations/`)**: 3-byte packet (`[op:4][flags:4][ch:4][srcTag:4][val:8]`) stored as `INTEGER` in D1.
- **Layers 1-2 (`src/engine.ts`)**: `SensorModule`, `EgoMaskModule`, `BypassModule`, `GrowthModule`, `DRERHook` + anti-stagnation regulator.
- **Layer 3 (`src/index.ts`, `src/probes.ts`)**: batched Cron execution (`*/5 * * * *`), D1 batch flush of dirty rows only, optional HTTP probing, and rare 60-minute summary report.

## Cloudflare Setup
1. Create D1 database:
   ```bash
   npx wrangler d1 create cf-microworld
   ```
2. Paste returned `database_id` into `wrangler.toml`.
3. Apply schema and seed (64 nodes + 192 edges):
   ```bash
   npx wrangler d1 migrations apply cf-microworld --remote
   ```
4. Set optional secrets:
   ```bash
   npx wrangler secret put ADMIN_TOKEN
   # optional:
   npx wrangler secret put REPORT_WEBHOOK
   npx wrangler secret put LLM_WEBHOOK
   ```
5. Deploy (or connect GitHub repo in Cloudflare Workers Builds):
   ```bash
   npx wrangler deploy
   ```

## Endpoints
- `GET /health` — public liveness check.
- `GET /status` — requires `Authorization: Bearer <ADMIN_TOKEN>`.
- `POST /tick` — manual tick batch, requires `Authorization: Bearer <ADMIN_TOKEN>`.
- `POST /report` — force report generation, requires `Authorization: Bearer <ADMIN_TOKEN>`.
