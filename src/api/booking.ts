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

const bookingRouter = express.Router();

bookingRouter
  .route("/")
  .get(isAuthenticated, isAdmin, getAllBookings)
  .post(isAuthenticated, createBooking);

bookingRouter.route("/promo/validate").post(validatePromoEndpoint);
bookingRouter.route("/cancel").post(isAuthenticated, cancelBooking);

// Hotel Partner bookings routes
bookingRouter
  .route("/partner")
  .get(isAuthenticated, isHotelPartner, getPartnerBookings);
bookingRouter
  .route("/partner/:id/status")
  .patch(isAuthenticated, isHotelPartner, updateBookingStatusPartner);

bookingRouter
  .route("/hotels/:id")
  .get(isAuthenticated, isAdmin, getBookingsbyHotelId);
bookingRouter.route("/users/:id").get(isAuthenticated, getBookingsbyUserId);
bookingRouter
  .route("/:id/status")
  .patch(isAuthenticated, isAdmin, updateBookingStatusAdmin);

export default bookingRouter;
