"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const finance_1 = require("../application/finance");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const security_middleware_1 = require("./middlewares/security-middleware");
const financeRouter = express_1.default.Router();
// Public read-only StayLux Bank Transfer instructions & cancellation/payout policy
financeRouter.route("/bank-details").get(finance_1.getPublicBankDetails);
// Hotel Partner Finance & Overdue Payout Escalation
financeRouter
    .route("/partner/summary")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, finance_1.getPartnerFinanceSummary);
financeRouter
    .route("/partner/bookings/:id/payout-reminder")
    .post((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, finance_1.sendPartnerPayoutReminder);
// Admin Finance, Bank Settings, Payout Settlements & AI Budget Switch
financeRouter
    .route("/admin/summary")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.getAdminFinanceSummary);
financeRouter
    .route("/admin/settings")
    .patch(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.updatePlatformCommissionSettings);
financeRouter
    .route("/admin/bank-settings")
    .patch(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.updateAdminBankAndPayoutSettings);
financeRouter
    .route("/admin/ai-settings")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.getAdminAiSettings)
    .patch(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.updateAdminAiSettings);
financeRouter
    .route("/admin/hotels/:hotelId/commission")
    .patch((0, security_middleware_1.validateObjectId)("hotelId"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.updateHotelCommissionRate);
financeRouter
    .route("/admin/hotels/:hotelId/settle-due")
    .post((0, security_middleware_1.validateObjectId)("hotelId"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.settleHotelDueCommissions);
financeRouter
    .route("/admin/bookings/:id/settle")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.settleSingleBookingCommission);
financeRouter
    .route("/admin/bookings/:id/payout-reply")
    .post((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, finance_1.replyPartnerPayoutMessageAdmin);
exports.default = financeRouter;
