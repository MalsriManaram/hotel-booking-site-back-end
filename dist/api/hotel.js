"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const hotel_1 = require("./../application/hotel");
const hotel_partner_1 = require("./../application/hotel-partner");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const availability_1 = require("../application/availability");
const embedding_1 = require("../application/embedding");
const retrieve_1 = require("../application/retrieve");
const concierge_1 = require("../application/concierge");
const hotel_filters_1 = require("../application/hotel-filters");
const rate_limit_middleware_1 = require("./middlewares/rate-limit-middleware");
const security_middleware_1 = require("./middlewares/security-middleware");
const hotelsRouter = express_1.default.Router();
const conciergeLimiter = (0, rate_limit_middleware_1.createRateLimiter)(8, 60000);
hotelsRouter.route("/locations").get(hotel_1.getHotelLocations);
hotelsRouter.route("/filters").get(hotel_filters_1.getHotelFilters);
hotelsRouter
    .route("/admin/stats")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, hotel_1.getAdminDashboardStats);
hotelsRouter
    .route("/admin/all")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, hotel_1.getAdminAllHotels);
hotelsRouter
    .route("/embeddings/create")
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, embedding_1.createEmbeddings);
hotelsRouter.route("/search/retrieve").get(retrieve_1.retrieve);
hotelsRouter.route("/concierge").post(conciergeLimiter, concierge_1.conciergeChat);
// Hotel Partner routes (must come before /:id)
hotelsRouter
    .route("/partner/stats")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, hotel_partner_1.getPartnerDashboardStats);
hotelsRouter
    .route("/partner/my-hotels")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, hotel_partner_1.getPartnerHotels);
hotelsRouter
    .route("/partner")
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, hotel_partner_1.createPartnerHotel);
hotelsRouter
    .route("/partner/:id/listing")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, hotel_partner_1.togglePartnerHotelListing);
hotelsRouter
    .route("/partner/:id/inventory")
    .get((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, availability_1.getPartnerHotelInventory);
hotelsRouter
    .route("/partner/:id/rooms")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, availability_1.updatePartnerRoomInventory);
hotelsRouter
    .route("/partner/:id/room-changes")
    .post((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, hotel_partner_1.submitPartnerRoomChanges);
hotelsRouter
    .route("/partner/:id/blocks")
    .post((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, availability_1.createRoomBlock);
hotelsRouter
    .route("/partner/:id/blocks/:blockId")
    .delete((0, security_middleware_1.validateObjectId)("id", "blockId"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, availability_1.deleteRoomBlock);
hotelsRouter
    .route("/partner/:id")
    .put((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, hotel_partner_1.updatePartnerHotel)
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, hotel_partner_1.deletePartnerHotel);
hotelsRouter
    .route("/")
    .get(hotel_1.getAllHotels)
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, hotel_1.createHotel);
hotelsRouter
    .route("/:id/availability")
    .get((0, security_middleware_1.validateObjectId)("id"), hotel_1.getHotelAvailability);
hotelsRouter
    .route("/:id/approval")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, hotel_1.updateHotelApproval);
hotelsRouter
    .route("/:id/room-changes/review")
    .patch((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, hotel_1.reviewHotelRoomChangesAdmin);
hotelsRouter
    .route("/:id")
    .get((0, security_middleware_1.validateObjectId)("id"), hotel_1.getHotelById)
    .put((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, hotel_1.updateHotel)
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, hotel_1.deleteHotel);
exports.default = hotelsRouter;
