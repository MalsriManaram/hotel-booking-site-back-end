"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const booking_1 = require("./../application/booking");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const rate_limit_middleware_1 = require("./middlewares/rate-limit-middleware");
const security_middleware_1 = require("./middlewares/security-middleware");
const bookingRouter = express_1.default.Router();
const bookingCreateLimiter = (0, rate_limit_middleware_1.createRateLimiter)(15, 60000);
const promoValidateLimiter = (0, rate_limit_middleware_1.createRateLimiter)(20, 60000);
bookingRouter
    .route("/")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, booking_1.getAllBookings)
    .post(bookingCreateLimiter, authentication_middleware_1.isAuthenticated, booking_1.createBooking);
bookingRouter
    .route("/promo/validate")
    .post(promoValidateLimiter, booking_1.validatePromoEndpoint);
bookingRouter.route("/cancel").post(authentication_middleware_1.isAuthenticated, booking_1.cancelBooking);
bookingRouter
    .route("/user/:id")
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, booking_1.deleteOldBookingUser);
bookingRouter
    .route("/:id/payment-proof")
    .post((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, booking_1.submitPaymentProof);
bookingRouter
    .route("/:id/request-refund")
    .post((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, booking_1.requestBookingRefund);
// Hotel Partner bookings route (strictly read-only & privacy-masked; old records can be hidden)
bookingRouter
    .route("/partner")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, booking_1.getPartnerBookings);
bookingRouter
    .route("/partner/:id")
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, booking_1.deleteOldBookingPartner);
bookingRouter
    .route("/hotels/:id")
    .get((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, booking_1.getBookingsbyHotelId);
bookingRouter.route("/users/:id").get(authentication_middleware_1.isAuthenticated, booking_1.getBookingsbyUserId);
bookingRouter
    .route("/:id/status")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, booking_1.updateBookingStatusAdmin);
bookingRouter
    .route("/:id/reject-slip")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, booking_1.rejectPaymentProofAdmin);
bookingRouter
    .route("/:id/refund")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, booking_1.markBookingRefundedAdmin);
bookingRouter
    .route("/:id")
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, booking_1.deleteBookingAdmin);
exports.default = bookingRouter;
