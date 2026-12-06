import express from "express";
import {
  getAllHotels,
  getAdminAllHotels,
  getPartnerHotels,
  getHotelById,
  createHotel,
  deleteHotel,
  updateHotel,
  createPartnerHotel,
  updatePartnerHotel,
  deletePartnerHotel,
  togglePartnerHotelListing,
  updateHotelApproval,
  getHotelLocations,
  getHotelAvailability,
  getAdminDashboardStats,
  getPartnerDashboardStats,
} from "./../application/hotel";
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
import { retrieve, conciergeChat } from "../application/retrieve";

const hotelsRouter = express.Router();

hotelsRouter.route("/locations").get(getHotelLocations);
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
hotelsRouter.route("/concierge").post(conciergeChat);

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
  .patch(isAuthenticated, isHotelPartner, togglePartnerHotelListing);
hotelsRouter
  .route("/partner/:id/inventory")
  .get(isAuthenticated, isHotelPartner, getPartnerHotelInventory);
hotelsRouter
  .route("/partner/:id/rooms")
  .patch(isAuthenticated, isHotelPartner, updatePartnerRoomInventory);
hotelsRouter
  .route("/partner/:id/blocks")
  .post(isAuthenticated, isHotelPartner, createRoomBlock);
hotelsRouter
  .route("/partner/:id/blocks/:blockId")
  .delete(isAuthenticated, isHotelPartner, deleteRoomBlock);
hotelsRouter
  .route("/partner/:id")
  .put(isAuthenticated, isHotelPartner, updatePartnerHotel)
  .delete(isAuthenticated, isHotelPartner, deletePartnerHotel);

hotelsRouter
  .route("/")
  .get(getAllHotels)
  .post(isAuthenticated, isAdmin, createHotel);

hotelsRouter.route("/:id/availability").get(getHotelAvailability);
hotelsRouter
  .route("/:id/approval")
  .patch(isAuthenticated, isAdmin, updateHotelApproval);

hotelsRouter
  .route("/:id")
  .get(getHotelById)
  .put(isAuthenticated, isAdmin, updateHotel)
  .delete(isAuthenticated, isAdmin, deleteHotel);

export default hotelsRouter;
