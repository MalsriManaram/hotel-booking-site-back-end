import express from "express";
import {
  createBooking,
  getBookingsbyUserId,
  cancelBooking,
  getBookingsbyHotelId,
  getAllBookings,
  getPartnerBookings,
  updateBookingStatusAdmin,
  updateBookingStatusPartner,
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

// Hotel Partner bookings routes
bookingRouter
  .route("/partner")
  .get(isAuthenticated, isHotelPartner, getPartnerBookings);
bookingRouter
  .route("/partner/:id/status")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    updateBookingStatusPartner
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

export default bookingRouter;
