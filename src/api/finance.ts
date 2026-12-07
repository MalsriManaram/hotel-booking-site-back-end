import express from "express";
import {
  getPartnerFinanceSummary,
  getAdminFinanceSummary,
  updatePlatformCommissionSettings,
  updateHotelCommissionRate,
  settleSingleBookingCommission,
  settleHotelDueCommissions,
  getAdminAiSettings,
  updateAdminAiSettings,
} from "../application/finance";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import {
  isAdmin,
  isHotelPartner,
} from "./middlewares/authorization-middleware";
import { validateObjectId } from "./middlewares/security-middleware";

const financeRouter = express.Router();

financeRouter
  .route("/partner/summary")
  .get(isAuthenticated, isHotelPartner, getPartnerFinanceSummary);

financeRouter
  .route("/admin/summary")
  .get(isAuthenticated, isAdmin, getAdminFinanceSummary);
financeRouter
  .route("/admin/settings")
  .patch(isAuthenticated, isAdmin, updatePlatformCommissionSettings);
financeRouter
  .route("/admin/ai-settings")
  .get(isAuthenticated, isAdmin, getAdminAiSettings)
  .patch(isAuthenticated, isAdmin, updateAdminAiSettings);
financeRouter
  .route("/admin/hotels/:hotelId/commission")
  .patch(
    validateObjectId("hotelId"),
    isAuthenticated,
    isAdmin,
    updateHotelCommissionRate
  );
financeRouter
  .route("/admin/hotels/:hotelId/settle-due")
  .post(
    validateObjectId("hotelId"),
    isAuthenticated,
    isAdmin,
    settleHotelDueCommissions
  );
financeRouter
  .route("/admin/bookings/:id/settle")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isAdmin,
    settleSingleBookingCommission
  );

export default financeRouter;
