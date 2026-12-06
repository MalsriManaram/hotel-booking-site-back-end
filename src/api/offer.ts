import express from "express";
import {
  getPublicOffers,
  getOffersForHotel,
  getAdminOffers,
  createOffer,
  updateOffer,
  deleteOffer,
  getPartnerOffers,
  createPartnerOffer,
  updatePartnerOffer,
  deletePartnerOffer,
} from "../application/offer";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import {
  isAdmin,
  isHotelPartner,
} from "./middlewares/authorization-middleware";

const offerRouter = express.Router();

offerRouter.route("/admin").get(isAuthenticated, isAdmin, getAdminOffers);
offerRouter.route("/hotel/:hotelId").get(getOffersForHotel);

// Hotel Partner Offers routes
offerRouter
  .route("/partner")
  .get(isAuthenticated, isHotelPartner, getPartnerOffers)
  .post(isAuthenticated, isHotelPartner, createPartnerOffer);
offerRouter
  .route("/partner/:id")
  .put(isAuthenticated, isHotelPartner, updatePartnerOffer)
  .delete(isAuthenticated, isHotelPartner, deletePartnerOffer);

offerRouter
  .route("/")
  .get(getPublicOffers)
  .post(isAuthenticated, isAdmin, createOffer);
offerRouter
  .route("/:id")
  .put(isAuthenticated, isAdmin, updateOffer)
  .delete(isAuthenticated, isAdmin, deleteOffer);

export default offerRouter;
