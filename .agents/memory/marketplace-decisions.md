---
name: Marketplace architecture decisions
description: Durable choices for the repuestos marketplace foundation.
---

The workspace and preview use Replit-managed PostgreSQL and Clerk. Current Render production uses a separate Supabase database through Supavisor session mode; confirm the target for each environment. Server-side role and merchant ownership checks remain authoritative; client visibility is not a security boundary.

**Why:** The original setup used Replit-managed PostgreSQL, but the Render startup log and Supabase schema output confirmed that production uses a separate database.

**How to apply:** Verify which database each environment's `DATABASE_URL` reaches before changing schema. Do not use Replit's database tools to inspect or mutate Render's Supabase database. Apply approved production changes through explicit, idempotent migrations.

Clerk remains the source of authentication credentials; the database stores only the local role mapping. `SUPER_ADMIN` is assigned server-side only after the primary Clerk email is verified; public metadata is never an authorization source. Keep local user IDs stable so historical orders and ratings remain linked.

**Why:** Public metadata and client payloads can be changed outside the trusted server. Re-keying a user by email can also detach historical records that reference the original ID.

**How to apply:** Keep public registration mapped to `customer`; the verified `SUPER_ADMIN` alone grants or revokes delegated platform-settings access. Selected admins may change the daily rate, global Pago Móvil receiver, and customer/merchant/admin roles, but cannot grant access, create a `SUPER_ADMIN`, or change delivery locations. Enforce these rules on the server, not through menu visibility or Clerk metadata.

**Why:** The user requested access for only the admins they select while retaining sole control over further delegation and Super Admin privileges.

Buyer Pago Móvil transfers go to Ruta 44's global receiver. Platform admins verify that funds arrived before an order becomes paid; merchants can start fulfillment only after that verification.

**Why:** Merchants do not receive the buyer's transfer, so they cannot verify a deposit into Ruta 44's account.

**How to apply:** Keep one platform receiver in checkout, restrict payment approval/rejection to platform admins, and show merchants the verified order so they can begin preparation. Do not route buyer payments to merchant-specific accounts unless the product owner changes this decision.

Treat the merchant-entered amount as the payout base; administrative markup is added above it. A completed sale keeps its original base, markup, public amount, merchant payout, RUTA 44 gain, and exchange rate. Pricing-rule precedence is exact product, text match, category, then global.

**Why:** Historical orders and settlements must remain stable after catalog prices or administrative rules change.

**How to apply:** Calculate public prices and financial snapshots on the server from persisted data. Never derive old order amounts from current product or rule values.