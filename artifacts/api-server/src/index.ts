import "dotenv/config";
import app from "./app";
import {
  ensureMerchantErpSchema,
  ensurePlatformPayoutsSchema,
  ensureAdminSettingsAccessSchema,
  ensurePricingSchema,
  pool,
} from "@workspace/db";
import { logger } from "./lib/logger";
import { ensureMarketplaceSeed } from "./lib/seed";
import { startOrderExpirationJob } from "./jobs/order-expiration";

const rawPort = process.env["PORT"] || "5000";

const port = Number(rawPort);
const databaseStartupRetryDelaysMs = [1000, 2000, 4000];

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

function isDatabasePoolCapacityError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /EMAXCONNSESSION|max clients reached|too many clients/i.test(error.message);
}

async function initializeDatabaseWithRetry(): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await ensurePricingSchema();
      await ensureMerchantErpSchema();
      await ensurePlatformPayoutsSchema();
      await ensureAdminSettingsAccessSchema();
      await ensureMarketplaceSeed();
      return;
    } catch (err) {
      const delayMs = databaseStartupRetryDelaysMs[attempt];
      if (delayMs === undefined || !isDatabasePoolCapacityError(err)) {
        throw err;
      }
      logger.warn(
        { err, retry: attempt + 1, delayMs },
        "Database session pool is full during startup; retrying initialization",
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

process.on("unhandledRejection", (reason) => {
  logger.error({ reason }, "Unhandled promise rejection detected in server process");
});

initializeDatabaseWithRetry()
  .then(() => {
    const server = app.listen(port, (err) => {
      if (err) {
        logger.error({ err }, "Error listening on port");
        process.exit(1);
      }
      logger.info({ port }, "Server listening");
      // Start background order expiration worker
      startOrderExpirationJob();
    });

    const shutdown = async (signal: string) => {
      logger.info({ signal }, "Graceful shutdown initiated. Closing HTTP server and DB connections...");
      server.close(async () => {
        try {
          await pool.end();
          logger.info("PostgreSQL connection pool cleanly closed.");
        } catch (poolErr) {
          logger.error({ poolErr }, "Error closing PostgreSQL connection pool");
        }
        process.exit(0);
      });
    };

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  })
  .catch((err) => {
    logger.error({ err }, "Could not initialize marketplace database");
    process.exit(1);
  });
