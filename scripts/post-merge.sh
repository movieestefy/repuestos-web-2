#!/bin/bash
set -euo pipefail

pnpm install --frozen-lockfile

# The legacy db:push command replays the non-idempotent base migration and
# fails on initialized databases. Drizzle push reconciles the current schema
# safely; it does not auto-approve destructive changes.
pnpm --filter @workspace/db exec drizzle-kit push
pnpm --filter @workspace/db run migrate-pricing-snapshots
