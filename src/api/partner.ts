import express from "express";
import {
  getMyPartnerStatus,
  getMyPartnerProfile,
  updateMyPartnerProfile,
  claimPartnerRole,
  submitPartnerApplication,
  createPartnerManuallyAdmin,
  getAllPartnerApplications,
  getClerkPartnerUsers,
  reviewPartnerApplication,
  revokePartnerAccess,
  deletePartnerApplicationAdmin,
  deleteMyPartnerProfile,
} from "../application/partner";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import { isAdmin, isHotelPartner } from "./middlewares/authorization-middleware";
import { createRateLimiter } from "./middlewares/rate-limit-middleware";
import { validateObjectId } from "./middlewares/security-middleware";

const partnerRouter = express.Router();
const partnerApplyLimiter = createRateLimiter(5, 5 * 60_000);

partnerRouter
  .route("/me")
  .get(isAuthenticated, getMyPartnerStatus)
  .delete(isAuthenticated, isHotelPartner, deleteMyPartnerProfile);
partnerRouter
  .route("/profile")
  .get(isAuthenticated, isHotelPartner, getMyPartnerProfile)
  .put(isAuthenticated, isHotelPartner, updateMyPartnerProfile);
partnerRouter
  .route("/claim-partner-role")
  .post(isAuthenticated, claimPartnerRole);
partnerRouter
  .route("/apply")
  .post(partnerApplyLimiter, isAuthenticated, submitPartnerApplication);

partnerRouter
  .route("/admin")
  .get(isAuthenticated, isAdmin, getAllPartnerApplications);
partnerRouter
  .route("/admin/create")
  .post(isAuthenticated, isAdmin, createPartnerManuallyAdmin);
partnerRouter
  .route("/admin/users")
  .get(isAuthenticated, isAdmin, getClerkPartnerUsers);
partnerRouter
  .route("/admin/:id/review")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isAdmin,
    reviewPartnerApplication
  );
partnerRouter
  .route("/admin/:id/revoke")
  .patch(validateObjectId("id"), isAuthenticated, isAdmin, revokePartnerAccess);
partnerRouter
  .route("/admin/:id")
  .delete(
    validateObjectId("id"),
    isAuthenticated,
    isAdmin,
    deletePartnerApplicationAdmin
  );

export default partnerRouter;
