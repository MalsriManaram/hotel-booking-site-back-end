import express from "express";
import {
  getPublicDestinations,
  getAdminDestinations,
  createDestination,
  updateDestination,
  deleteDestination,
} from "../application/destination";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import { isAdmin } from "./middlewares/authorization-middleware";
import { validateObjectId } from "./middlewares/security-middleware";

const destinationRouter = express.Router();

destinationRouter
  .route("/admin")
  .get(isAuthenticated, isAdmin, getAdminDestinations);
destinationRouter
  .route("/")
  .get(getPublicDestinations)
  .post(isAuthenticated, isAdmin, createDestination);
destinationRouter
  .route("/:id")
  .put(validateObjectId("id"), isAuthenticated, isAdmin, updateDestination)
  .delete(validateObjectId("id"), isAuthenticated, isAdmin, deleteDestination);

export default destinationRouter;
