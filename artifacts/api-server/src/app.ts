import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import pinoHttp from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import router from "./routes";
import { logger } from "./lib/logger";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
  getClerkProxyHost,
} from "./middlewares/clerkProxyMiddleware";
import { globalLimiter } from "./middlewares/rateLimiters";

const app: Express = express();

// Trust reverse proxies (Cloudflare, Load Balancers, Replit edge) to read real client IPs
app.set("trust proxy", 1);

// HTTP Security headers (OWASP ZAP Plugin 10055: Explicit directives without fallback)
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        imgSrc: [
          "'self'",
          "data:",
          "https://images.unsplash.com",
          "https://drive.google.com",
          "https://*.googleusercontent.com",
        ],
      },
    },
  })
);

// Global Security Middleware (OWASP ZAP Plugins 10063 & 10049)
// Injects Permissions-Policy and Anti-Cache headers for private/mutation routes
app.use((req: Request, res: Response, next: NextFunction) => {
  // Plugin 10063: Permissions-Policy
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), browsing-topics=(), payment=(), usb=()"
  );

  const urlPath = req.originalUrl || req.path;

  // Skip Clerk proxy to prevent interfering with Clerk's upstream headers
  if (!urlPath.startsWith("/api/__clerk")) {
    const sensitivePrefixes = [
      "/api/orders",
      "/api/auth",
      "/api/admin",
      "/api/merchant",
    ];

    const isSensitivePath = sensitivePrefixes.some((prefix) =>
      urlPath.startsWith(prefix)
    );
    const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);

    // Plugin 10049: Anti-Cache headers for sensitive endpoints and mutating operations
    if (isSensitivePath || isMutation) {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate, private");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
    }
  }

  next();
});

// Gzip / Deflate compression for response payloads (speeds up JSON responses for high concurrency)
app.use(compression());

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
const allowedOrigins = [
  process.env.FRONTEND_URL,
  "http://localhost:3000",
  "http://localhost:5173",
  "http://localhost:4173",
].filter(Boolean) as string[];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      try {
        const hostname = new URL(origin).hostname;
        if (
          allowedOrigins.includes(origin) ||
          hostname.endsWith(".vercel.app") ||
          hostname === "localhost" ||
          hostname === "127.0.0.1" ||
          process.env.NODE_ENV !== "production"
        ) {
          return callback(null, true);
        }
      } catch {
        // Fallback for non-standard origin URLs
      }
      return callback(null, origin);
    },
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization", "Accept", "X-Requested-With"],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  })
);

const clerkSecretKey = process.env.CLERK_SECRET_KEY;
if (!clerkSecretKey) {
  throw new Error("CLERK_SECRET_KEY must be configured on the server.");
}

app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
app.use(
  clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(
      getClerkProxyHost(req) ?? "",
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
    secretKey: clerkSecretKey,
  })),
);

// Selective payload limits: 50kb for general API endpoints, 10mb for file uploads, receipts, and imports
app.use((req, res, next) => {
  const isLargePayload =
    req.path.includes("/upload-receipt") ||
    req.path.includes("/products/import") ||
    req.path.includes("/payment-receiver");
  const limit = isLargePayload ? "10mb" : "50kb";
  express.json({ limit })(req, res, next);
});
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Rate limiting: Global tier for all API endpoints
app.use("/api", globalLimiter);

// Register application API routes
app.use("/api", router);

// Eliminación de 404 HTML nativo de Express (OWASP ZAP Hardening):
// Garantiza respuestas JSON con cabeceras de seguridad activas en rutas no encontradas
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: "NotFound",
    message: "Ruta no encontrada",
  });
});

// Centralized error handler avoiding fallback to Express native HTML finalhandler
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err }, "Unhandled server error caught in Express pipeline");
  const isValidationError = err?.name === "ZodError" || Array.isArray(err?.issues);
  const statusCode = isValidationError
    ? 400
    : typeof err?.status === "number"
      ? err.status
      : typeof err?.statusCode === "number"
        ? err.statusCode
        : 500;
  res.status(statusCode).json({
    error: isValidationError ? "ValidationError" : err?.name || "InternalServerError",
    message: isValidationError ? "Los datos enviados no son válidos." : err?.message || "Error interno del servidor",
  });
});

export default app;
