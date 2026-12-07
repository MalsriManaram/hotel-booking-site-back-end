import express from "express";
import "dotenv/config";
import connectDB from "./infrastructure/db";
import logger from "./infrastructure/logger";

import GlobalErrorHandlingMiddleware from "./api/middlewares/global-error-handling-middleware";
import {
  sanitizeRequestMiddleware,
  securityHeadersMiddleware,
} from "./api/middlewares/security-middleware";
import { createRateLimiter } from "./api/middlewares/rate-limit-middleware";
import cors from "cors";
import { clerkMiddleware } from "@clerk/express";

import hotelsRouter from "./api/hotel";
import bookingRouter from "./api/booking";
import contactRouter from "./api/contact";
import reviewRouter from "./api/review";
import wishlistRouter from "./api/wishlist";
import offerRouter from "./api/offer";
import faqRouter from "./api/faq";
import destinationRouter from "./api/destination";
import partnerRouter from "./api/partner";
import financeRouter from "./api/finance";
import siteContentRouter from "./api/site-content";
import accountRouter from "./api/account";
import { ensureDefaultSiteContent } from "./application/site-content";
import { getPlatformSettings } from "./infrastructure/schemas/PlatformSettings";
import { ensureDefaultFaqs } from "./application/faq";
import { ensureDefaultDestinations } from "./application/destination";
import { ensureExistingHotelsPartnerReady } from "./infrastructure/seed-hotels";

const app = express();
const isProduction =
  String(process.env.NODE_ENV || process.env.ENV || "").toLowerCase() ===
  "production";

app.disable("x-powered-by");
app.set("trust proxy", 1);

const normalizeOrigin = (url: string) => url.trim().replace(/\/+$/, "");

const DEFAULT_PROD_ORIGINS = [
  "https://staylux-hotel-booking-system-malsri.netlify.app",
];

const configuredOrigins = [
  ...DEFAULT_PROD_ORIGINS,
  ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(",") : []),
  ...(process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(",")
    : []),
]
  .map(normalizeOrigin)
  .filter(Boolean);

const devOrigins = isProduction
  ? []
  : [
      "http://localhost:5173",
      "http://localhost:5174",
      "http://127.0.0.1:5173",
    ];

const allowedOrigins = new Set([...configuredOrigins, ...devOrigins]);

app.use(securityHeadersMiddleware);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      const cleanOrigin = normalizeOrigin(origin);
      const isAllowedDevLocalhost =
        !isProduction && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(cleanOrigin);

      if (allowedOrigins.has(cleanOrigin) || isAllowedDevLocalhost) {
        callback(null, true);
      } else {
        callback(new Error("Origin not allowed by CORS"));
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    optionsSuccessStatus: 204,
  })
);

app.use(clerkMiddleware());
app.use(express.json({ limit: "5mb" }));
app.use(sanitizeRequestMiddleware);
app.use("/api", createRateLimiter(150, 60_000));

app.get("/api/health", (_req, res) => {
  res.status(200).json({ status: "ok", service: "StayLux Backend API" });
});

// Ensure DB connection is ready and fail fast with 503 if unavailable
app.use(async (_req, res, next) => {
  const connected = await connectDB();
  if (!connected) {
    res.status(503).json({
      message: "Service temporarily unavailable. Please try again in a moment.",
    });
    return;
  }
  next();
});

app.use("/api/hotels", hotelsRouter);
app.use("/api/bookings", bookingRouter);
app.use("/api/contacts", contactRouter);
app.use("/api/reviews", reviewRouter);
app.use("/api/wishlists", wishlistRouter);
app.use("/api/offers", offerRouter);
app.use("/api/faqs", faqRouter);
app.use("/api/destinations", destinationRouter);
app.use("/api/partners", partnerRouter);
app.use("/api/finance", financeRouter);
app.use("/api/site-content", siteContentRouter);
app.use("/api/account", accountRouter);

app.use(GlobalErrorHandlingMiddleware);

const PORT = process.env.PORT || 8000;
if (!process.env.VERCEL) {
  connectDB().then((connected) => {
    if (!connected) return;
    Promise.allSettled([
      ensureDefaultSiteContent(),
      getPlatformSettings(),
      ensureDefaultFaqs(),
      ensureDefaultDestinations(),
      ensureExistingHotelsPartnerReady(),
    ]).catch((err) => {
      logger.warn("Startup default content seed warning:", err?.message ?? err);
    });
  });
  app.listen(PORT, () => logger.info(`Server is running on port ${PORT}`));
}

export default app;
