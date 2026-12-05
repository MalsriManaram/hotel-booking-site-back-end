import express from "express";
import {
  getPublicOffers,
  getAdminOffers,
  createOffer,
  updateOffer,
  deleteOffer,
} from "../application/offer";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import { isAdmin } from "./middlewares/authorization-middleware";

const offerRouter = express.Router();

offerRouter.route("/admin").get(isAuthenticated, isAdmin, getAdminOffers);
offerRouter
  .route("/")
  .get(getPublicOffers)
  .post(isAuthenticated, isAdmin, createOffer);
offerRouter
  .route("/:id")
  .put(isAuthenticated, isAdmin, updateOffer)
  .delete(isAuthenticated, isAdmin, deleteOffer);

export default offerRouter;
