import express from "express";
import {
  getSiteContent,
  updateSiteContent,
  resetSiteContent,
} from "../application/site-content";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import { isAdmin } from "./middlewares/authorization-middleware";

const siteContentRouter = express.Router();

siteContentRouter
  .route("/")
  .get(getSiteContent)
  .put(isAuthenticated, isAdmin, updateSiteContent);

siteContentRouter
  .route("/reset")
  .post(isAuthenticated, isAdmin, resetSiteContent);

export default siteContentRouter;
