import express from "express";
import {
  createBooking,
  submitPaymentProof,
  rejectPaymentProofAdmin,
  getBookingsbyUserId,
  cancelBooking,
  requestBookingRefund,
  deleteOldBookingUser,
  deleteOldBookingPartner,
  getBookingsbyHotelId,
  getAllBookings,
  getPartnerBookings,
  updateBookingStatusAdmin,
  markBookingRefundedAdmin,
  deleteBookingAdmin,
  validatePromoEndpoint,
} from "./../application/booking";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import {
  isAdmin,
  isHotelPartner,
} from "./middlewares/authorization-middleware";
import { createRateLimiter } from "./middlewares/rate-limit-middleware";
import { validateObjectId } from "./middlewares/security-middleware";

const bookingRouter = express.Router();
const bookingCreateLimiter = createRateLimiter(15, 60_000);
const promoValidateLimiter = createRateLimiter(20, 60_000);

bookingRouter
  .route("/")
  .get(isAuthenticated, isAdmin, getAllBookings)
  .post(bookingCreateLimiter, isAuthenticated, createBooking);

bookingRouter
  .route("/promo/validate")
  .post(promoValidateLimiter, validatePromoEndpoint);
bookingRouter.route("/cancel").post(isAuthenticated, cancelBooking);
bookingRouter
  .route("/user/:id")
  .delete(validateObjectId("id"), isAuthenticated, deleteOldBookingUser);
bookingRouter
  .route("/:id/payment-proof")
  .post(validateObjectId("id"), isAuthenticated, submitPaymentProof);
bookingRouter
  .route("/:id/request-refund")
  .post(validateObjectId("id"), isAuthenticated, requestBookingRefund);

// Hotel Partner bookings route (strictly read-only & privacy-masked; old records can be hidden)
bookingRouter
  .route("/partner")
  .get(isAuthenticated, isHotelPartner, getPartnerBookings);
bookingRouter
  .route("/partner/:id")
  .delete(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    deleteOldBookingPartner
  );

bookingRouter
  .route("/hotels/:id")
  .get(validateObjectId("id"), isAuthenticated, isAdmin, getBookingsbyHotelId);
bookingRouter.route("/users/:id").get(isAuthenticated, getBookingsbyUserId);
bookingRouter
  .route("/:id/status")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isAdmin,
    updateBookingStatusAdmin
  );
bookingRouter
  .route("/:id/reject-slip")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isAdmin,
    rejectPaymentProofAdmin
  );
bookingRouter
  .route("/:id/refund")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isAdmin,
    markBookingRefundedAdmin
  );
bookingRouter
  .route("/:id")
  .delete(validateObjectId("id"), isAuthenticated, isAdmin, deleteBookingAdmin);

export default bookingRouter;
