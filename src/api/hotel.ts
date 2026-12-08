import express from "express";
import {
  getAllHotels,
  getAdminAllHotels,
  getHotelById,
  createHotel,
  deleteHotel,
  updateHotel,
  updateHotelApproval,
  reviewHotelRoomChangesAdmin,
  getHotelLocations,
  getHotelAvailability,
  getAdminDashboardStats,
} from "./../application/hotel";
import {
  getPartnerHotels,
  createPartnerHotel,
  updatePartnerHotel,
  submitPartnerRoomChanges,
  deletePartnerHotel,
  togglePartnerHotelListing,
  getPartnerDashboardStats,
} from "./../application/hotel-partner";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import {
  isAdmin,
  isHotelPartner,
} from "./middlewares/authorization-middleware";
import {
  getPartnerHotelInventory,
  updatePartnerRoomInventory,
  createRoomBlock,
  deleteRoomBlock,
} from "../application/availability";
import { createEmbeddings } from "../application/embedding";
import { retrieve } from "../application/retrieve";
import { conciergeChat } from "../application/concierge";
import { getHotelFilters } from "../application/hotel-filters";
import { createRateLimiter } from "./middlewares/rate-limit-middleware";
import { validateObjectId } from "./middlewares/security-middleware";

const hotelsRouter = express.Router();
const conciergeLimiter = createRateLimiter(8, 60_000);

hotelsRouter.route("/locations").get(getHotelLocations);
hotelsRouter.route("/filters").get(getHotelFilters);
hotelsRouter
  .route("/admin/stats")
  .get(isAuthenticated, isAdmin, getAdminDashboardStats);
hotelsRouter
  .route("/admin/all")
  .get(isAuthenticated, isAdmin, getAdminAllHotels);
hotelsRouter
  .route("/embeddings/create")
  .post(isAuthenticated, isAdmin, createEmbeddings);
hotelsRouter.route("/search/retrieve").get(retrieve);
hotelsRouter.route("/concierge").post(conciergeLimiter, conciergeChat);

// Hotel Partner routes (must come before /:id)
hotelsRouter
  .route("/partner/stats")
  .get(isAuthenticated, isHotelPartner, getPartnerDashboardStats);
hotelsRouter
  .route("/partner/my-hotels")
  .get(isAuthenticated, isHotelPartner, getPartnerHotels);
hotelsRouter
  .route("/partner")
  .post(isAuthenticated, isHotelPartner, createPartnerHotel);
hotelsRouter
  .route("/partner/:id/listing")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    togglePartnerHotelListing
  );
hotelsRouter
  .route("/partner/:id/inventory")
  .get(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    getPartnerHotelInventory
  );
hotelsRouter
  .route("/partner/:id/rooms")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    updatePartnerRoomInventory
  );
hotelsRouter
  .route("/partner/:id/room-changes")
  .post(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    submitPartnerRoomChanges
  );
hotelsRouter
  .route("/partner/:id/blocks")
  .post(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    createRoomBlock
  );
hotelsRouter
  .route("/partner/:id/blocks/:blockId")
  .delete(
    validateObjectId("id", "blockId"),
    isAuthenticated,
    isHotelPartner,
    deleteRoomBlock
  );
hotelsRouter
  .route("/partner/:id")
  .put(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    updatePartnerHotel
  )
  .delete(
    validateObjectId("id"),
    isAuthenticated,
    isHotelPartner,
    deletePartnerHotel
  );

hotelsRouter
  .route("/")
  .get(getAllHotels)
  .post(isAuthenticated, isAdmin, createHotel);

hotelsRouter
  .route("/:id/availability")
  .get(validateObjectId("id"), getHotelAvailability);
hotelsRouter
  .route("/:id/approval")
  .patch(validateObjectId("id"), isAuthenticated, isAdmin, updateHotelApproval);
hotelsRouter
  .route("/:id/room-changes/review")
  .patch(
    validateObjectId("id"),
    isAuthenticated,
    isAdmin,
    reviewHotelRoomChangesAdmin
  );

hotelsRouter
  .route("/:id")
  .get(validateObjectId("id"), getHotelById)
  .put(validateObjectId("id"), isAuthenticated, isAdmin, updateHotel)
  .delete(validateObjectId("id"), isAuthenticated, isAdmin, deleteHotel);

export default hotelsRouter;
