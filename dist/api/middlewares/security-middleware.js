"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateObjectId = exports.sanitizeRequestMiddleware = exports.securityHeadersMiddleware = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const validation_error_1 = __importDefault(require("../../domain/errors/validation-error"));
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isProductionEnv = () => String(process.env.NODE_ENV || process.env.ENV || "").toLowerCase() ===
    "production";
/**
 * Sets standard HTTP security headers to protect against clickjacking,
 * MIME sniffing, XSS, and protocol downgrade attacks.
 */
const securityHeadersMiddleware = (_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("X-XSS-Protection", "0");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    if (isProductionEnv()) {
        res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
};
exports.securityHeadersMiddleware = securityHeadersMiddleware;
function sanitizeObjectInPlace(target) {
    if (!target || typeof target !== "object") {
        return target;
    }
    if (Array.isArray(target)) {
        for (let i = 0; i < target.length; i++) {
            target[i] = sanitizeObjectInPlace(target[i]);
        }
        return target;
    }
    const record = target;
    for (const key of Object.keys(record)) {
        if (key.startsWith("$") ||
            key.includes(".") ||
            BLOCKED_KEYS.has(key)) {
            delete record[key];
            continue;
        }
        record[key] = sanitizeObjectInPlace(record[key]);
    }
    return record;
}
/**
 * Recursively strips MongoDB operator keys (starting with "$" or containing ".")
 * and prototype-pollution keys from req.body, req.query, and req.params.
 */
const sanitizeRequestMiddleware = (req, _res, next) => {
    if (req.body && typeof req.body === "object") {
        sanitizeObjectInPlace(req.body);
    }
    if (req.query && typeof req.query === "object") {
        sanitizeObjectInPlace(req.query);
    }
    if (req.params && typeof req.params === "object") {
        sanitizeObjectInPlace(req.params);
    }
    next();
};
exports.sanitizeRequestMiddleware = sanitizeRequestMiddleware;
/**
 * Validates that one or more route params are valid MongoDB ObjectIds
 * before reaching application handlers.
 */
const validateObjectId = (...paramNames) => (req, _res, next) => {
    const names = paramNames.length > 0 ? paramNames : ["id"];
    for (const name of names) {
        const value = req.params[name];
        if (!value || !mongoose_1.default.Types.ObjectId.isValid(value)) {
            next(new validation_error_1.default(`Invalid ${name} format`));
            return;
        }
    }
    next();
};
exports.validateObjectId = validateObjectId;
