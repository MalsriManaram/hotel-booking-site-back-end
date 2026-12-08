"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const review_1 = require("../application/review");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const rate_limit_middleware_1 = require("./middlewares/rate-limit-middleware");
const security_middleware_1 = require("./middlewares/security-middleware");
const reviewRouter = express_1.default.Router();
const reviewSubmitLimiter = (0, rate_limit_middleware_1.createRateLimiter)(10, 60000);
reviewRouter
    .route("/partner")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, review_1.getPartnerReviews);
reviewRouter
    .route("/hotel/:hotelId")
    .get((0, security_middleware_1.validateObjectId)("hotelId"), review_1.getReviewsByHotel);
reviewRouter
    .route("/")
    .post(reviewSubmitLimiter, authentication_middleware_1.isAuthenticated, review_1.upsertReview);
reviewRouter
    .route("/:id/reply")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, review_1.replyToReview)
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, review_1.deleteReviewReply);
reviewRouter
    .route("/:id")
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, review_1.deleteReview);
exports.default = reviewRouter;
