import { pool } from "../index";

/**
 * Idempotent schema setup for merchant operations.
 * Keep DDL additive so existing marketplace and order data is preserved.
 */
export async function ensureMerchantErpSchema(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      ALTER TABLE merchants
        ADD COLUMN IF NOT EXISTS business_name text,
        ADD COLUMN IF NOT EXISTS rif text,
        ADD COLUMN IF NOT EXISTS contact_phone text,
        ADD COLUMN IF NOT EXISTS address text,
        ADD COLUMN IF NOT EXISTS business_hours text,
        ADD COLUMN IF NOT EXISTS has_delivery boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS low_stock_threshold integer NOT NULL DEFAULT 5;
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'merchants_low_stock_threshold_range'
            AND conrelid = 'merchants'::regclass
        ) THEN
          ALTER TABLE merchants ADD CONSTRAINT merchants_low_stock_threshold_range
            CHECK (low_stock_threshold >= 0 AND low_stock_threshold <= 1000000);
        END IF;
      END $$;

      CREATE TABLE IF NOT EXISTS merchant_customers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        name text NOT NULL,
        phone text NOT NULL DEFAULT '',
        email text NOT NULL DEFAULT '',
        tax_id text NOT NULL DEFAULT '',
        address text NOT NULL DEFAULT '',
        notes text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS merchant_customers_merchant_name_idx
        ON merchant_customers(merchant_id, name);
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_customers_merchant_phone_unique
        ON merchant_customers(merchant_id, phone) WHERE phone <> '';

      CREATE TABLE IF NOT EXISTS merchant_suppliers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        name text NOT NULL,
        phone text NOT NULL DEFAULT '',
        email text NOT NULL DEFAULT '',
        tax_id text NOT NULL DEFAULT '',
        address text NOT NULL DEFAULT '',
        notes text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS merchant_suppliers_merchant_name_idx
        ON merchant_suppliers(merchant_id, name);
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_suppliers_merchant_phone_unique
        ON merchant_suppliers(merchant_id, phone) WHERE phone <> '';

      CREATE TABLE IF NOT EXISTS merchant_inventory_variants (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        sku text NOT NULL,
        brand text NOT NULL DEFAULT '',
        measure text NOT NULL DEFAULT '',
        side text NOT NULL DEFAULT '',
        size text NOT NULL DEFAULT '',
        color text NOT NULL DEFAULT '',
        condition text NOT NULL DEFAULT 'new',
        base_price_usd numeric(14, 2) NOT NULL,
        price_usd numeric(14, 2) NOT NULL,
        markup_percent numeric(6, 2) NOT NULL DEFAULT 0,
        stock integer NOT NULL DEFAULT 0,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT merchant_inventory_variants_prices_nonnegative
          CHECK (price_usd >= 0 AND base_price_usd >= 0),
        CONSTRAINT merchant_inventory_variants_markup_range
          CHECK (markup_percent >= 0 AND markup_percent <= 500),
        CONSTRAINT merchant_inventory_variants_stock_range
          CHECK (stock >= 0 AND stock <= 1000000)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_inventory_variants_merchant_sku_unique
        ON merchant_inventory_variants(merchant_id, sku);
      CREATE INDEX IF NOT EXISTS merchant_inventory_variants_product_idx
        ON merchant_inventory_variants(merchant_id, product_id, is_active);

      CREATE TABLE IF NOT EXISTS merchant_inventory_movements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        product_id uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
        variant_id uuid REFERENCES merchant_inventory_variants(id) ON DELETE RESTRICT,
        movement_type text NOT NULL,
        quantity_delta integer NOT NULL,
        stock_before integer NOT NULL,
        stock_after integer NOT NULL,
        reason text NOT NULL,
        reference_id uuid,
        created_by text REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT merchant_inventory_movements_nonzero_delta CHECK (quantity_delta <> 0),
        CONSTRAINT merchant_inventory_movements_stock_nonnegative
          CHECK (stock_before >= 0 AND stock_after >= 0),
        CONSTRAINT merchant_inventory_movements_type_check
          CHECK (movement_type IN ('opening', 'adjustment', 'sale', 'sale_reversal', 'purchase', 'damage'))
      );
      CREATE INDEX IF NOT EXISTS merchant_inventory_movements_merchant_created_idx
        ON merchant_inventory_movements(merchant_id, created_at);
      CREATE INDEX IF NOT EXISTS merchant_inventory_movements_product_created_idx
        ON merchant_inventory_movements(product_id, created_at);

      CREATE TABLE IF NOT EXISTS merchant_ledger_accounts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        account_type text NOT NULL,
        customer_id uuid REFERENCES merchant_customers(id) ON DELETE RESTRICT,
        supplier_id uuid REFERENCES merchant_suppliers(id) ON DELETE RESTRICT,
        description text NOT NULL,
        idempotency_key text,
        total_usd numeric(14, 2) NOT NULL,
        paid_usd numeric(14, 2) NOT NULL DEFAULT 0,
        due_date date,
        status text NOT NULL DEFAULT 'open',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT merchant_ledger_accounts_direction_check CHECK (
          (account_type = 'receivable' AND customer_id IS NOT NULL AND supplier_id IS NULL) OR
          (account_type = 'payable' AND supplier_id IS NOT NULL AND customer_id IS NULL)
        ),
        CONSTRAINT merchant_ledger_accounts_total_positive
          CHECK (total_usd > 0 AND paid_usd >= 0 AND paid_usd <= total_usd),
        CONSTRAINT merchant_ledger_accounts_status_check CHECK (status IN ('open', 'paid'))
      );
      CREATE INDEX IF NOT EXISTS merchant_ledger_accounts_merchant_type_status_idx
        ON merchant_ledger_accounts(merchant_id, account_type, status);
      CREATE INDEX IF NOT EXISTS merchant_ledger_accounts_customer_idx
        ON merchant_ledger_accounts(merchant_id, customer_id);
      CREATE INDEX IF NOT EXISTS merchant_ledger_accounts_supplier_idx
        ON merchant_ledger_accounts(merchant_id, supplier_id);
      ALTER TABLE merchant_ledger_accounts ADD COLUMN IF NOT EXISTS idempotency_key text;
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_ledger_accounts_idempotency_unique
        ON merchant_ledger_accounts(merchant_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS merchant_ledger_payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        account_id uuid NOT NULL REFERENCES merchant_ledger_accounts(id) ON DELETE RESTRICT,
        amount_usd numeric(14, 2) NOT NULL,
        amount_bs numeric(14, 2) NOT NULL DEFAULT 0,
        exchange_rate numeric(14, 4) NOT NULL DEFAULT 1,
        method text NOT NULL DEFAULT 'other',
        note text NOT NULL DEFAULT '',
        idempotency_key text,
        created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT merchant_ledger_payments_amount_positive
          CHECK (amount_usd > 0 AND amount_bs >= 0 AND exchange_rate > 0)
      );
      CREATE INDEX IF NOT EXISTS merchant_ledger_payments_account_created_idx
        ON merchant_ledger_payments(merchant_id, account_id, created_at);
      ALTER TABLE merchant_ledger_payments ADD COLUMN IF NOT EXISTS idempotency_key text;
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_ledger_payments_idempotency_unique
        ON merchant_ledger_payments(merchant_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS merchant_pos_sales (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        sale_number text NOT NULL,
        customer_id uuid REFERENCES merchant_customers(id) ON DELETE RESTRICT,
        customer_name text NOT NULL,
        customer_phone text NOT NULL DEFAULT '',
        notes text NOT NULL DEFAULT '',
        total_usd numeric(14, 2) NOT NULL,
        total_bs numeric(14, 2) NOT NULL,
        discount_usd numeric(14, 2) NOT NULL DEFAULT 0,
        exchange_rate numeric(14, 4) NOT NULL,
        amount_paid_usd numeric(14, 2) NOT NULL DEFAULT 0,
        idempotency_key text,
        status text NOT NULL DEFAULT 'unpaid',
        ledger_account_id uuid REFERENCES merchant_ledger_accounts(id) ON DELETE SET NULL,
        created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT merchant_pos_sales_totals_valid CHECK (
          total_usd > 0 AND total_bs >= 0 AND discount_usd >= 0 AND discount_usd < total_usd AND exchange_rate > 0 AND
          amount_paid_usd >= 0 AND amount_paid_usd <= total_usd
        ),
        CONSTRAINT merchant_pos_sales_status_valid CHECK (status IN ('paid', 'partial', 'unpaid', 'void'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_pos_sales_number_unique
        ON merchant_pos_sales(merchant_id, sale_number);
      CREATE INDEX IF NOT EXISTS merchant_pos_sales_merchant_created_idx
        ON merchant_pos_sales(merchant_id, created_at);
      CREATE INDEX IF NOT EXISTS merchant_pos_sales_merchant_status_idx
        ON merchant_pos_sales(merchant_id, status);
      ALTER TABLE merchant_pos_sales
        ADD COLUMN IF NOT EXISTS discount_usd numeric(14, 2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS idempotency_key text;
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'merchant_pos_sales_discount_valid'
            AND conrelid = 'merchant_pos_sales'::regclass
        ) THEN
          ALTER TABLE merchant_pos_sales ADD CONSTRAINT merchant_pos_sales_discount_valid
            CHECK (discount_usd >= 0 AND discount_usd < total_usd);
        END IF;
      END $$;
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_pos_sales_idempotency_unique
        ON merchant_pos_sales(merchant_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS merchant_pos_sale_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        sale_id uuid NOT NULL REFERENCES merchant_pos_sales(id) ON DELETE RESTRICT,
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        product_id uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
        variant_id uuid REFERENCES merchant_inventory_variants(id) ON DELETE RESTRICT,
        product_name text NOT NULL,
        sku text NOT NULL,
        quantity integer NOT NULL,
        unit_price_usd numeric(14, 2) NOT NULL,
        base_unit_price_usd numeric(14, 2) NOT NULL,
        subtotal_usd numeric(14, 2) NOT NULL,
        cost_usd numeric(14, 2) NOT NULL,
        markup_percent numeric(6, 2) NOT NULL,
        CONSTRAINT merchant_pos_sale_items_quantity_positive CHECK (quantity > 0),
        CONSTRAINT merchant_pos_sale_items_amounts_valid CHECK (
          unit_price_usd >= 0 AND base_unit_price_usd >= 0 AND subtotal_usd >= 0 AND
          cost_usd >= 0 AND markup_percent >= 0 AND markup_percent <= 500
        )
      );
      CREATE INDEX IF NOT EXISTS merchant_pos_sale_items_sale_idx
        ON merchant_pos_sale_items(merchant_id, sale_id);

      CREATE TABLE IF NOT EXISTS merchant_pos_payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        sale_id uuid NOT NULL REFERENCES merchant_pos_sales(id) ON DELETE RESTRICT,
        amount_usd numeric(14, 2) NOT NULL,
        amount_bs numeric(14, 2) NOT NULL,
        exchange_rate numeric(14, 4) NOT NULL,
        currency text NOT NULL,
        method text NOT NULL,
        note text NOT NULL DEFAULT '',
        idempotency_key text,
        created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT merchant_pos_payments_amount_valid CHECK (
          amount_usd > 0 AND amount_bs >= 0 AND exchange_rate > 0 AND currency IN ('USD', 'Bs')
        )
      );
      CREATE INDEX IF NOT EXISTS merchant_pos_payments_sale_created_idx
        ON merchant_pos_payments(merchant_id, sale_id, created_at);
      ALTER TABLE merchant_pos_payments ADD COLUMN IF NOT EXISTS idempotency_key text;
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_pos_payments_idempotency_unique
        ON merchant_pos_payments(merchant_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS merchant_cashbook_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
        sale_id uuid REFERENCES merchant_pos_sales(id) ON DELETE SET NULL,
        pos_payment_id uuid REFERENCES merchant_pos_payments(id) ON DELETE SET NULL,
        ledger_payment_id uuid REFERENCES merchant_ledger_payments(id) ON DELETE SET NULL,
        entry_type text NOT NULL,
        direction text NOT NULL,
        amount_usd numeric(14, 2) NOT NULL,
        amount_bs numeric(14, 2) NOT NULL,
        exchange_rate numeric(14, 4) NOT NULL,
        currency text NOT NULL,
        method text NOT NULL DEFAULT 'other',
        note text NOT NULL DEFAULT '',
        idempotency_key text,
        created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT merchant_cashbook_entry_valid CHECK (
          entry_type IN ('sale_payment', 'ledger_payment', 'expense', 'cash_in', 'cash_out') AND
          direction IN ('in', 'out') AND amount_usd > 0 AND amount_bs >= 0 AND
          exchange_rate > 0 AND currency IN ('USD', 'Bs')
        )
      );
      CREATE INDEX IF NOT EXISTS merchant_cashbook_merchant_created_idx
        ON merchant_cashbook_entries(merchant_id, created_at);
      ALTER TABLE merchant_cashbook_entries ADD COLUMN IF NOT EXISTS idempotency_key text;
      CREATE UNIQUE INDEX IF NOT EXISTS merchant_cashbook_idempotency_unique
        ON merchant_cashbook_entries(merchant_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
