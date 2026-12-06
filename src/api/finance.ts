import express from "express";
import {
  getPartnerFinanceSummary,
  getAdminFinanceSummary,
  updatePlatformCommissionSettings,
  updateHotelCommissionRate,
  settleSingleBookingCommission,
  settleHotelDueCommissions,
} from "../application/finance";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import {
  isAdmin,
  isHotelPartner,
} from "./middlewares/authorization-middleware";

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
  .route("/admin/hotels/:hotelId/commission")
  .patch(isAuthenticated, isAdmin, updateHotelCommissionRate);
financeRouter
  .route("/admin/hotels/:hotelId/settle-due")
  .post(isAuthenticated, isAdmin, settleHotelDueCommissions);
financeRouter
  .route("/admin/bookings/:id/settle")
  .patch(isAuthenticated, isAdmin, settleSingleBookingCommission);

export default financeRouter;
