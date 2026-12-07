"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
require("dotenv/config");
const db_1 = __importDefault(require("./infrastructure/db"));
const logger_1 = __importDefault(require("./infrastructure/logger"));
const global_error_handling_middleware_1 = __importDefault(require("./api/middlewares/global-error-handling-middleware"));
const security_middleware_1 = require("./api/middlewares/security-middleware");
const rate_limit_middleware_1 = require("./api/middlewares/rate-limit-middleware");
const cors_1 = __importDefault(require("cors"));
const express_2 = require("@clerk/express");
const hotel_1 = __importDefault(require("./api/hotel"));
const booking_1 = __importDefault(require("./api/booking"));
const contact_1 = __importDefault(require("./api/contact"));
const review_1 = __importDefault(require("./api/review"));
const wishlist_1 = __importDefault(require("./api/wishlist"));
const offer_1 = __importDefault(require("./api/offer"));
const faq_1 = __importDefault(require("./api/faq"));
const destination_1 = __importDefault(require("./api/destination"));
const partner_1 = __importDefault(require("./api/partner"));
const finance_1 = __importDefault(require("./api/finance"));
const site_content_1 = __importDefault(require("./api/site-content"));
const account_1 = __importDefault(require("./api/account"));
const site_content_2 = require("./application/site-content");
const PlatformSettings_1 = require("./infrastructure/schemas/PlatformSettings");
const faq_2 = require("./application/faq");
const destination_2 = require("./application/destination");
const seed_hotels_1 = require("./infrastructure/seed-hotels");
const app = (0, express_1.default)();
const isProduction = String(process.env.NODE_ENV || process.env.ENV || "").toLowerCase() ===
    "production";
app.disable("x-powered-by");
app.set("trust proxy", 1);
const normalizeOrigin = (url) => url.trim().replace(/\/+$/, "");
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
app.use(security_middleware_1.securityHeadersMiddleware);
app.use((0, cors_1.default)({
    origin: (origin, callback) => {
        if (!origin) {
            callback(null, true);
            return;
        }
        const cleanOrigin = normalizeOrigin(origin);
        const isAllowedDevLocalhost = !isProduction && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(cleanOrigin);
        if (allowedOrigins.has(cleanOrigin) || isAllowedDevLocalhost) {
            callback(null, true);
        }
        else {
            callback(new Error("Origin not allowed by CORS"));
        }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    optionsSuccessStatus: 204,
}));
app.use((0, express_2.clerkMiddleware)());
app.use(express_1.default.json({ limit: "5mb" }));
app.use(security_middleware_1.sanitizeRequestMiddleware);
app.use("/api", (0, rate_limit_middleware_1.createRateLimiter)(150, 60000));
app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok", service: "StayLux Backend API" });
});
// Ensure DB connection is ready and fail fast with 503 if unavailable
app.use(async (_req, res, next) => {
    const connected = await (0, db_1.default)();
    if (!connected) {
        res.status(503).json({
            message: "Service temporarily unavailable. Please try again in a moment.",
        });
        return;
    }
    next();
});
app.use("/api/hotels", hotel_1.default);
app.use("/api/bookings", booking_1.default);
app.use("/api/contacts", contact_1.default);
app.use("/api/reviews", review_1.default);
app.use("/api/wishlists", wishlist_1.default);
app.use("/api/offers", offer_1.default);
app.use("/api/faqs", faq_1.default);
app.use("/api/destinations", destination_1.default);
app.use("/api/partners", partner_1.default);
app.use("/api/finance", finance_1.default);
app.use("/api/site-content", site_content_1.default);
app.use("/api/account", account_1.default);
app.use(global_error_handling_middleware_1.default);
const PORT = process.env.PORT || 8000;
if (!process.env.VERCEL) {
    (0, db_1.default)().then((connected) => {
        if (!connected)
            return;
        Promise.allSettled([
            (0, site_content_2.ensureDefaultSiteContent)(),
            (0, PlatformSettings_1.getPlatformSettings)(),
            (0, faq_2.ensureDefaultFaqs)(),
            (0, destination_2.ensureDefaultDestinations)(),
            (0, seed_hotels_1.ensureExistingHotelsPartnerReady)(),
        ]).catch((err) => {
            logger_1.default.warn("Startup default content seed warning:", err?.message ?? err);
        });
    });
    app.listen(PORT, () => logger_1.default.info(`Server is running on port ${PORT}`));
}
exports.default = app;
