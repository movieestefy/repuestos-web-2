import { pool } from "../index";

/**
 * Idempotently creates the server-only platform payout ledger.
 * The table is additive and starts empty; existing marketplace data is untouched.
 */
export async function ensurePlatformPayoutsSchema(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.platform_payouts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES public.merchants(id) ON DELETE RESTRICT,
        amount_usd numeric(14, 2) NOT NULL,
        amount_bs numeric(14, 2) NOT NULL,
        exchange_rate numeric(14, 4) NOT NULL,
        currency text NOT NULL,
        method text NOT NULL,
        reference text NOT NULL,
        note text NOT NULL DEFAULT '',
        created_by text NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT platform_payouts_amount_valid
          CHECK (
            amount_usd > 0 AND amount_bs > 0 AND exchange_rate > 0 AND currency IN ('USD', 'Bs')
          ),
        CONSTRAINT platform_payouts_method_valid
          CHECK (method IN ('bank_transfer', 'mobile_payment', 'zelle', 'binance_usdt', 'cash', 'other')),
        CONSTRAINT platform_payouts_reference_valid
          CHECK (length(trim(reference)) BETWEEN 3 AND 120)
      );

      CREATE INDEX IF NOT EXISTS platform_payouts_merchant_created_idx
        ON public.platform_payouts(merchant_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS platform_payouts_reference_unique
        ON public.platform_payouts(merchant_id, method, reference);

      ALTER TABLE public.platform_payouts ENABLE ROW LEVEL SECURITY;
    `);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
