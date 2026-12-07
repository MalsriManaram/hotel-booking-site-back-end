"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRateLimiter = void 0;
const MAX_BUCKETS = 5000;
const createRateLimiter = (maxRequests = 10, windowMs = 60000) => {
    const buckets = new Map();
    const pruneExpired = (now) => {
        for (const [key, entry] of buckets.entries()) {
            if (entry.resetAt <= now) {
                buckets.delete(key);
            }
        }
        // Hard cap to prevent unbounded memory growth under IP-spoofing floods
        if (buckets.size > MAX_BUCKETS) {
            const overflow = buckets.size - MAX_BUCKETS;
            let removed = 0;
            for (const key of buckets.keys()) {
                buckets.delete(key);
                removed += 1;
                if (removed >= overflow)
                    break;
            }
        }
    };
    return (req, res, next) => {
        // Express resolves req.ip safely using app.set("trust proxy", 1) — never trust raw spoofable headers
        const ip = req.ip || req.socket?.remoteAddress || "unknown";
        const now = Date.now();
        if (buckets.size > 2000) {
            pruneExpired(now);
        }
        const record = buckets.get(ip);
        if (!record || record.resetAt <= now) {
            buckets.set(ip, { count: 1, resetAt: now + windowMs });
            res.setHeader("X-RateLimit-Limit", String(maxRequests));
            res.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - 1)));
            return next();
        }
        if (record.count >= maxRequests) {
            const retryAfterSec = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
            res.setHeader("Retry-After", String(retryAfterSec));
            res.setHeader("X-RateLimit-Limit", String(maxRequests));
            res.setHeader("X-RateLimit-Remaining", "0");
            res.status(429).json({
                message: "Too many requests. Please wait a moment and try again.",
            });
            return;
        }
        record.count += 1;
        res.setHeader("X-RateLimit-Limit", String(maxRequests));
        res.setHeader("X-RateLimit-Remaining", String(Math.max(0, maxRequests - record.count)));
        next();
    };
};
exports.createRateLimiter = createRateLimiter;
