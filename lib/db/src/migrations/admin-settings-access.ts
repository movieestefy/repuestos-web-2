import { pool } from "../index";

/**
 * Adds the delegated platform-settings permission without changing existing roles.
 */
export async function ensureAdminSettingsAccessSchema(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      ALTER TABLE public.users
      ADD COLUMN IF NOT EXISTS can_manage_platform_settings boolean NOT NULL DEFAULT false
    `);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
