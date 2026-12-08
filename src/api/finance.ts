import express from "express";
import {
  getPublicBankDetails,
  getPartnerFinanceSummary,
  sendPartnerPayoutReminder,
  replyPartnerPayoutMessageAdmin,
  getAdminFinanceSummary,
  updatePlatformCommissionSettings,
  updateAdminBankAndPayoutSettings,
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

// Public read-only StayLux Bank Transfer instructions & cancellation/payout policy
financeRouter.route("/bank-details").get(getPublicBankDetails);

// Hotel Partner Finance & Overdue Payout Escalation
financeRouter
  .route("/partner/summary")
  .get(isAuthenticated, isHotelPartner, getPartnerFinanceSummary);
financeRouter
  .route("/partner/bookings/:id/payout-reminder")
  .post(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    sendPartnerPayoutReminder
  );

// Admin Finance, Bank Settings, Payout Settlements & AI Budget Switch
financeRouter
  .route("/admin/summary")
  .get(isAuthenticated, isAdmin, getAdminFinanceSummary);
financeRouter
  .route("/admin/settings")
  .patch(isAuthenticated, isAdmin, updatePlatformCommissionSettings);
financeRouter
  .route("/admin/bank-settings")
  .patch(isAuthenticated, isAdmin, updateAdminBankAndPayoutSettings);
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
financeRouter
  .route("/admin/bookings/:id/payout-reply")
  .post(
    validateObjectId("id"),
    isAuthenticated,
    isAdmin,
    replyPartnerPayoutMessageAdmin
  );

export default financeRouter;
