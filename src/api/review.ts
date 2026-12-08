import express from "express";
import {
  getReviewsByHotel,
  upsertReview,
  deleteReview,
  getPartnerReviews,
  replyToReview,
  deleteReviewReply,
} from "../application/review";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import { isHotelPartner } from "./middlewares/authorization-middleware";
import { createRateLimiter } from "./middlewares/rate-limit-middleware";
import { validateObjectId } from "./middlewares/security-middleware";

const reviewRouter = express.Router();
const reviewSubmitLimiter = createRateLimiter(10, 60_000);

reviewRouter
  .route("/partner")
  .get(isAuthenticated, isHotelPartner, getPartnerReviews);
reviewRouter
  .route("/hotel/:hotelId")
  .get(validateObjectId("hotelId"), getReviewsByHotel);
reviewRouter
  .route("/")
  .post(reviewSubmitLimiter, isAuthenticated, upsertReview);
reviewRouter
  .route("/:id/reply")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    replyToReview
  )
  .delete(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    deleteReviewReply
  );
reviewRouter
  .route("/:id")
  .delete(validateObjectId("id"), isAuthenticated, deleteReview);

export default reviewRouter;
