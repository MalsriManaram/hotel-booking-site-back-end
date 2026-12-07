"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const offer_1 = require("../application/offer");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const security_middleware_1 = require("./middlewares/security-middleware");
const offerRouter = express_1.default.Router();
offerRouter.route("/admin").get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, offer_1.getAdminOffers);
offerRouter
    .route("/hotel/:hotelId")
    .get((0, security_middleware_1.validateObjectId)("hotelId"), offer_1.getOffersForHotel);
// Hotel Partner Offers routes
offerRouter
    .route("/partner")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, offer_1.getPartnerOffers)
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, offer_1.createPartnerOffer);
offerRouter
    .route("/partner/:id")
    .put((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, offer_1.updatePartnerOffer)
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isHotelPartner, offer_1.deletePartnerOffer);
offerRouter
    .route("/")
    .get(offer_1.getPublicOffers)
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, offer_1.createOffer);
offerRouter
    .route("/:id")
    .put((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, offer_1.updateOffer)
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, offer_1.deleteOffer);
exports.default = offerRouter;
