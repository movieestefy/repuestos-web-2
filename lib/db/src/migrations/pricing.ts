import { pool } from "../index";

/**
 * Idempotent additive migration for audited product pricing and order snapshots.
 * Existing product prices become the initial base price, with no historical surcharge.
 */
export async function ensurePricingSchema(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      ALTER TABLE products
        ADD COLUMN IF NOT EXISTS base_price_usd numeric(14, 2),
        ADD COLUMN IF NOT EXISTS markup_percent numeric(6, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS brand text,
        ADD COLUMN IF NOT EXISTS compatible_models text,
        ADD COLUMN IF NOT EXISTS location text,
        ADD COLUMN IF NOT EXISTS gallery_urls jsonb NOT NULL DEFAULT '[]'::jsonb;
      UPDATE products SET base_price_usd = price_usd WHERE base_price_usd IS NULL;
      ALTER TABLE products ALTER COLUMN base_price_usd SET NOT NULL;
      ALTER TABLE products ALTER COLUMN base_price_usd SET DEFAULT 0;

      ALTER TABLE order_items
        ADD COLUMN IF NOT EXISTS variant_id uuid,
        ADD COLUMN IF NOT EXISTS base_unit_price_usd numeric(14, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS merchant_subtotal_usd numeric(14, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS platform_profit_usd numeric(14, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS base_price_usd numeric(14, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS markup_percent numeric(5, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS surcharge_usd numeric(14, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS route44_profit_usd numeric(14, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS merchant_amount_usd numeric(14, 2) NOT NULL DEFAULT 0;
      UPDATE order_items SET
        base_unit_price_usd = CASE
          WHEN base_unit_price_usd = 0 AND base_price_usd <> 0 THEN base_price_usd
          WHEN base_unit_price_usd = 0 THEN unit_price_usd
          ELSE base_unit_price_usd
        END,
        merchant_subtotal_usd = CASE
          WHEN merchant_subtotal_usd = 0 AND merchant_amount_usd <> 0 THEN merchant_amount_usd
          WHEN merchant_subtotal_usd = 0 THEN unit_price_usd * quantity
          ELSE merchant_subtotal_usd
        END,
        platform_profit_usd = CASE
          WHEN platform_profit_usd = 0 AND route44_profit_usd <> 0 THEN route44_profit_usd
          ELSE platform_profit_usd
        END,
        base_price_usd = CASE
          WHEN base_price_usd = 0 AND base_unit_price_usd <> 0 THEN base_unit_price_usd
          WHEN base_price_usd = 0 THEN unit_price_usd
          ELSE base_price_usd
        END,
        merchant_amount_usd = CASE
          WHEN merchant_amount_usd = 0 AND merchant_subtotal_usd <> 0 THEN merchant_subtotal_usd
          WHEN merchant_amount_usd = 0 AND base_price_usd <> 0 THEN base_price_usd * quantity
          WHEN merchant_amount_usd = 0 THEN unit_price_usd * quantity
          ELSE merchant_amount_usd
        END,
        route44_profit_usd = CASE
          WHEN route44_profit_usd = 0 AND platform_profit_usd <> 0 THEN platform_profit_usd
          ELSE route44_profit_usd
        END
      WHERE (base_price_usd = 0 OR merchant_amount_usd = 0) AND unit_price_usd <> 0;

      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'products_pricing_values_check' AND conrelid = 'products'::regclass
        ) THEN
          ALTER TABLE products ADD CONSTRAINT products_pricing_values_check
            CHECK (base_price_usd >= 0 AND markup_percent >= 0 AND markup_percent <= 100 AND price_usd >= 0);
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'order_items_financial_snapshot_check' AND conrelid = 'order_items'::regclass
        ) THEN
          ALTER TABLE order_items ADD CONSTRAINT order_items_financial_snapshot_check
            CHECK (
              base_price_usd >= 0 AND markup_percent >= 0 AND markup_percent <= 100 AND
              surcharge_usd >= 0 AND route44_profit_usd >= 0 AND merchant_amount_usd >= 0
            );
        END IF;
      END $$;

      CREATE TABLE IF NOT EXISTS product_variants (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        name text NOT NULL,
        sku text NOT NULL,
        base_price_usd numeric(14, 2) NOT NULL,
        markup_percent numeric(5, 2) NOT NULL DEFAULT 0,
        price_usd numeric(14, 2) NOT NULL,
        stock integer NOT NULL DEFAULT 0 CHECK (stock >= 0),
        image_url text,
        gallery_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
        is_visible boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(product_id, sku),
        CHECK (base_price_usd >= 0),
        CHECK (markup_percent >= 0 AND markup_percent <= 100)
      );
      ALTER TABLE product_variants
        ADD COLUMN IF NOT EXISTS image_url text,
        ADD COLUMN IF NOT EXISTS gallery_urls jsonb NOT NULL DEFAULT '[]'::jsonb;
      CREATE INDEX IF NOT EXISTS product_variants_product_id_idx ON product_variants(product_id);

      CREATE TABLE IF NOT EXISTS media_uploads (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        object_path text NOT NULL UNIQUE,
        merchant_id uuid NOT NULL,
        product_id uuid,
        variant_id uuid,
        uploaded_by text NOT NULL,
        content_type text NOT NULL,
        size_bytes integer NOT NULL,
        verified_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE media_uploads
        ADD COLUMN IF NOT EXISTS product_id uuid,
        ADD COLUMN IF NOT EXISTS variant_id uuid;
      CREATE UNIQUE INDEX IF NOT EXISTS media_uploads_object_path_unique ON media_uploads(object_path);
      CREATE INDEX IF NOT EXISTS media_uploads_merchant_idx ON media_uploads(merchant_id, created_at);

      CREATE TABLE IF NOT EXISTS pricing_rules (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        scope text NOT NULL CHECK (scope IN ('global', 'category', 'match', 'product')),
        category text,
        match_text text,
        product_id uuid REFERENCES products(id) ON DELETE CASCADE,
        percentage numeric(5, 2) NOT NULL CHECK (percentage >= 0 AND percentage <= 100),
        is_active boolean NOT NULL DEFAULT true,
        created_by text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK (
          (scope = 'global' AND category IS NULL AND match_text IS NULL AND product_id IS NULL) OR
          (scope = 'category' AND category IS NOT NULL AND match_text IS NULL AND product_id IS NULL) OR
          (scope = 'match' AND category IS NULL AND match_text IS NOT NULL AND product_id IS NULL) OR
          (scope = 'product' AND category IS NULL AND match_text IS NULL AND product_id IS NOT NULL)
        )
      );
      CREATE INDEX IF NOT EXISTS pricing_rules_active_scope_idx ON pricing_rules(is_active, scope);

      CREATE TABLE IF NOT EXISTS pricing_rule_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        rule_id uuid NOT NULL REFERENCES pricing_rules(id),
        actor_id text NOT NULL,
        matched_count integer NOT NULL CHECK (matched_count >= 0),
        snapshots jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS pricing_rule_events_rule_id_idx ON pricing_rule_events(rule_id);
      CREATE INDEX IF NOT EXISTS pricing_rule_events_created_at_idx ON pricing_rule_events(created_at);
    `);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
