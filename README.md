# cf-microworld

Cloud-only NPC microworld running on Cloudflare Workers + Cron Triggers + D1 inside Free tier limits, with an optional Workers AI Chronicler layer.

## Architecture
- **Layer 0 (`src/protocol.ts`, `migrations/`)**: 3-byte packet (`[op:4][flags:4][ch:4][srcTag:4][val:8]`) stored as `INTEGER` in D1.
- **Layers 1-2 (`src/engine.ts`)**: `SensorModule`, `EgoMaskModule`, `BypassModule`, `GrowthModule`, `DRERHook` + anti-stagnation regulator.
- **Layer 3 (`src/index.ts`, `src/probes.ts`)**: batched Cron execution (`*/5 * * * *`), D1 batch flush of dirty rows only, optional HTTP probing, and rare 60-minute summary report.
- **Layer 5 Optional Chronicler (`src/chronicler.ts`, `migrations/0003_chronicler.sql`)**: uses Workers AI (`env.AI`) to turn anomalies, `bypass` attempts, `DRER` bursts, and dormancy into a 2-3 paragraph chronicle with adaptive mood and free focus selection. Guarded by D1 daily UTC neuron tracking (`ai_quota`) and error `4006` circuit breaker.

## Cloudflare Setup
1. Create D1 database:
   ```bash
   npx wrangler d1 create cf-microworld
   ```
2. Paste returned `database_id` into `wrangler.toml`.
3. Apply migrations (including `0003_chronicler.sql`):
   ```bash
   npx wrangler d1 migrations apply cf-microworld --remote
   ```
4. Set secrets:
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
- `GET /health` — public liveness check (includes `ai_bound`).
- `GET /status` — state, metrics, and today's `ai_quota` (`Bearer <ADMIN_TOKEN>`).
- `GET /chronicles` — latest literary chronicles (`Bearer <ADMIN_TOKEN>`).
- `POST /chronicle` — force-generate one chronicle respecting neuron budget (`Bearer <ADMIN_TOKEN>`).
- `POST /tick` — manual tick batch (`Bearer <ADMIN_TOKEN>`).
- `POST /report` — force summary report (`Bearer <ADMIN_TOKEN>`).

## Chronicler Config Vars (`wrangler.toml`)
- `CHRONICLER_ENABLED` — `"1"` to enable, `"0"` to disable.
- `CHRONICLER_MODEL` — default `@cf/meta/llama-3.1-8b-instruct-fast`.
- `CHRONICLER_INTERVAL_SEC` — default `7200` (2h); early trigger allowed after `CHRONICLER_MIN_COOLDOWN_SEC` (`1800`) on notable shifts.
- `AI_DAILY_NEURON_LIMIT` — default `10000` (Free tier daily UTC quota).
- `CHRONICLER_MIN_RESERVE` — default `2500` (leaves reserve untouched for other tasks).
- `CHRONICLER_EST_COST` — default `450` (minimum estimated neurons checked before calling `env.AI.run`).
