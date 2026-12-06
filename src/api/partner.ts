import express from "express";
import {
  getMyPartnerStatus,
  submitPartnerApplication,
  getAllPartnerApplications,
  reviewPartnerApplication,
  revokePartnerAccess,
} from "../application/partner";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import { isAdmin } from "./middlewares/authorization-middleware";

const partnerRouter = express.Router();

partnerRouter.route("/me").get(isAuthenticated, getMyPartnerStatus);
partnerRouter.route("/apply").post(isAuthenticated, submitPartnerApplication);

partnerRouter
  .route("/admin")
  .get(isAuthenticated, isAdmin, getAllPartnerApplications);
partnerRouter
  .route("/admin/:id/review")
  .patch(isAuthenticated, isAdmin, reviewPartnerApplication);
partnerRouter
  .route("/admin/:id/revoke")
  .patch(isAuthenticated, isAdmin, revokePartnerAccess);

export default partnerRouter;
