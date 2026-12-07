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
import { validateObjectId } from "./middlewares/security-middleware";

const offerRouter = express.Router();

offerRouter.route("/admin").get(isAuthenticated, isAdmin, getAdminOffers);
offerRouter
  .route("/hotel/:hotelId")
  .get(validateObjectId("hotelId"), getOffersForHotel);

// Hotel Partner Offers routes
offerRouter
  .route("/partner")
  .get(isAuthenticated, isHotelPartner, getPartnerOffers)
  .post(isAuthenticated, isHotelPartner, createPartnerOffer);
offerRouter
  .route("/partner/:id")
  .put(validateObjectId("id"), isAuthenticated, isHotelPartner, updatePartnerOffer)
  .delete(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    deletePartnerOffer
  );

offerRouter
  .route("/")
  .get(getPublicOffers)
  .post(isAuthenticated, isAdmin, createOffer);
offerRouter
  .route("/:id")
  .put(validateObjectId("id"), isAuthenticated, isAdmin, updateOffer)
  .delete(validateObjectId("id"), isAuthenticated, isAdmin, deleteOffer);

export default offerRouter;
