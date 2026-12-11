---
name: Render Supabase pool limit
description: Current Render API connection mode and the Supabase session-pool limit.
---

Current Render production uses Supabase through Supavisor session mode, which reported a 15-client pool limit. The Replit development database is separate.

**Why:** A Render startup log failed during schema initialization with `EMAXCONNSESSION` and `max clients are limited to pool_size: 15`.

**How to apply:** Keep each API process at five or fewer PostgreSQL connections, use short idle connection retention, and retry only transient pool-exhaustion errors during startup. Confirm Render's `DATABASE_URL` target before production schema changes; Replit's database query tools do not access this Supabase database.
