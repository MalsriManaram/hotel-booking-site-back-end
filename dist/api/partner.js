"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const partner_1 = require("../application/partner");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const rate_limit_middleware_1 = require("./middlewares/rate-limit-middleware");
const security_middleware_1 = require("./middlewares/security-middleware");
const partnerRouter = express_1.default.Router();
const partnerApplyLimiter = (0, rate_limit_middleware_1.createRateLimiter)(5, 5 * 60000);
partnerRouter
    .route("/me")
    .get(authentication_middleware_1.isAuthenticated, partner_1.getMyPartnerStatus)
    .delete(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, partner_1.deleteMyPartnerProfile);
partnerRouter
    .route("/profile")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, partner_1.getMyPartnerProfile)
    .put(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, partner_1.updateMyPartnerProfile);
partnerRouter
    .route("/claim-partner-role")
    .post(authentication_middleware_1.isAuthenticated, partner_1.claimPartnerRole);
partnerRouter
    .route("/apply")
    .post(partnerApplyLimiter, authentication_middleware_1.isAuthenticated, partner_1.submitPartnerApplication);
partnerRouter
    .route("/admin")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, partner_1.getAllPartnerApplications);
partnerRouter
    .route("/admin/create")
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, partner_1.createPartnerManuallyAdmin);
partnerRouter
    .route("/admin/users")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, partner_1.getClerkPartnerUsers);
partnerRouter
    .route("/admin/:id/review")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, partner_1.reviewPartnerApplication);
partnerRouter
    .route("/admin/:id/revoke")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, partner_1.revokePartnerAccess);
partnerRouter
    .route("/admin/:id")
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, partner_1.deletePartnerApplicationAdmin);
exports.default = partnerRouter;
