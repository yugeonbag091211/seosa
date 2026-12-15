# R2 public snapshots — phase 1 (draft)
This change is OFF by default and does not migrate or delete data.
- Only GET /api/init and GET /api/hotdeals?view=today-drop&limit=60, anonymous exact query shapes.
- Existing private R2 bucket, separate public-cache/v1/preview and production keys.
- Publisher is explicit: node scripts/publish-public-cache.js. Requires SEOSA_PUBLIC_CACHE_PUBLISH=1 and SEOSA_PUBLIC_CACHE_TARGET=preview. Production publishing additionally requires SEOSA_PUBLIC_CACHE_ALLOW_PRODUCTION=1. Do not enable on preview until its Neon data source and R2 credentials have been verified.
- Reader is opt-in via SEOSA_R2_PUBLIC_CACHE_ENABLED=1. Default maximum ages are existing 300/120 seconds; optional SEOSA_PUBLIC_CACHE_MAX_AGE_SECONDS (cap 1800) is a freshness tradeoff and requires explicit approval before use. Cache miss, bad/partial payload, date rollover or R2 failure falls back to existing Neon path.
- Test: node scripts/test-public-cache.js. Full regression, live parity, cache hit-rate and CU measurements still required. Snapshot publication is not wired to production collection yet: inspect actual successful write outcomes and R2 secret availability first; avoid refreshing after no-op jobs.
- Follow-up: snapshot product pages and public price history only after per-option freshness and invalidation are verified. Search/login/wish/AI untouched. Existing history archive unchanged.
- Cost finding: daily-prices schedules 48 slots/day, volatile-prices 23, and search warmup every five minutes (the warmup branch is DB-free by code inspection). Daily jobs also check alerts even on no-op runs; measure actual job overlaps and DB queries before adjusting cadence. Do not reduce real price collection coverage.
- Rollback: leave reader/publisher flags off. Never merge or enable production before review.
