"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAdminOrPartner = exports.isHotelPartner = exports.isAdmin = exports.checkIsHotelPartnerRequest = exports.checkIsAdminRequest = exports.getUserRole = void 0;
exports.invalidateRoleCache = invalidateRoleCache;
const express_1 = require("@clerk/express");
const forbidden_error_1 = __importDefault(require("../../domain/errors/forbidden-error"));
const unauthorized_error_1 = __importDefault(require("../../domain/errors/unauthorized-error"));
const authentication_middleware_1 = require("./authentication-middleware");
// Short-lived cache for Clerk publicMetadata role lookups when JWT claims omit metadata
const roleCache = new Map();
const CACHE_TTL_MS = 60000;
function invalidateRoleCache(userId) {
    if (userId)
        roleCache.delete(userId);
}
function normalizeRole(raw) {
    if (raw === "admin")
        return "admin";
    if (raw === "hotel_partner" || raw === "hotel")
        return "hotel_partner";
    if (raw === "user")
        return "user";
    return null;
}
const getUserRole = async (req) => {
    let auth = req?.auth;
    try {
        const clerkAuth = (0, express_1.getAuth)(req);
        if (clerkAuth?.userId)
            auth = clerkAuth;
    }
    catch {
        // fallback to req.auth
    }
    const userId = auth?.userId || (0, authentication_middleware_1.getRequestUserId)(req) || undefined;
    if (!userId)
        return "user";
    const claims = auth?.sessionClaims;
    const claimRole = normalizeRole(claims?.metadata?.role) ||
        normalizeRole(claims?.publicMetadata?.role) ||
        normalizeRole(claims?.role);
    if (claimRole === "admin" || claimRole === "hotel_partner") {
        return claimRole;
    }
    const cached = roleCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.role;
    }
    try {
        const user = await express_1.clerkClient.users.getUser(userId);
        const resolved = normalizeRole(user?.publicMetadata?.role) || "user";
        roleCache.set(userId, {
            role: resolved,
            expiresAt: Date.now() + CACHE_TTL_MS,
        });
        return resolved;
    }
    catch {
        return "user";
    }
};
exports.getUserRole = getUserRole;
const checkIsAdminRequest = async (req) => {
    const role = await (0, exports.getUserRole)(req);
    return role === "admin";
};
exports.checkIsAdminRequest = checkIsAdminRequest;
const checkIsHotelPartnerRequest = async (req) => {
    const role = await (0, exports.getUserRole)(req);
    return role === "hotel_partner";
};
exports.checkIsHotelPartnerRequest = checkIsHotelPartnerRequest;
const isAdmin = async (req, res, next) => {
    try {
        const userId = (0, authentication_middleware_1.getRequestUserId)(req);
        if (!userId) {
            return next(new unauthorized_error_1.default("Authentication required"));
        }
        const adminAllowed = await (0, exports.checkIsAdminRequest)(req);
        if (!adminAllowed) {
            return next(new forbidden_error_1.default("Admin privileges required"));
        }
        next();
    }
    catch (error) {
        next(error);
    }
};
exports.isAdmin = isAdmin;
const isHotelPartner = async (req, res, next) => {
    try {
        const userId = (0, authentication_middleware_1.getRequestUserId)(req);
        if (!userId) {
            return next(new unauthorized_error_1.default("Authentication required"));
        }
        const role = await (0, exports.getUserRole)(req);
        if (role !== "hotel_partner" && role !== "admin") {
            return next(new forbidden_error_1.default("Hotel partner privileges required"));
        }
        next();
    }
    catch (error) {
        next(error);
    }
};
exports.isHotelPartner = isHotelPartner;
exports.isAdminOrPartner = exports.isHotelPartner;
