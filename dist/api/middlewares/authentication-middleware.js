"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAuthenticated = void 0;
exports.getRequestUserId = getRequestUserId;
const express_1 = require("@clerk/express");
const unauthorized_error_1 = __importDefault(require("../../domain/errors/unauthorized-error"));
function getRequestUserId(req) {
    try {
        const authObj = (0, express_1.getAuth)(req);
        if (authObj?.userId)
            return authObj.userId;
    }
    catch {
        // Fallback to req.auth
    }
    const legacyUserId = req?.auth?.userId;
    return legacyUserId || null;
}
const isAuthenticated = (req, res, next) => {
    const userId = getRequestUserId(req);
    if (!userId) {
        return next(new unauthorized_error_1.default("Authentication required"));
    }
    // Ensure legacy (req as any).auth.userId is always populated for downstream handlers
    if (!req.auth) {
        req.auth = { userId };
    }
    else if (!req.auth.userId) {
        req.auth.userId = userId;
    }
    next();
};
exports.isAuthenticated = isAuthenticated;
