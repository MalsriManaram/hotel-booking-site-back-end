import express from "express";
import {
  getReviewsByHotel,
  upsertReview,
  deleteReview,
  getPartnerReviews,
  replyToReview,
} from "../application/review";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import { isHotelPartner } from "./middlewares/authorization-middleware";

const reviewRouter = express.Router();

reviewRouter
  .route("/partner")
  .get(isAuthenticated, isHotelPartner, getPartnerReviews);
reviewRouter.route("/hotel/:hotelId").get(getReviewsByHotel);
reviewRouter.route("/").post(isAuthenticated, upsertReview);
reviewRouter
  .route("/:id/reply")
  .patch(isAuthenticated, isHotelPartner, replyToReview);
reviewRouter.route("/:id").delete(isAuthenticated, deleteReview);

export default reviewRouter;
