"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const destination_1 = require("../application/destination");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const security_middleware_1 = require("./middlewares/security-middleware");
const destinationRouter = express_1.default.Router();
destinationRouter
    .route("/admin")
    .get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, destination_1.getAdminDestinations);
destinationRouter
    .route("/")
    .get(destination_1.getPublicDestinations)
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, destination_1.createDestination);
destinationRouter
    .route("/:id")
    .put((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, destination_1.updateDestination)
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, destination_1.deleteDestination);
exports.default = destinationRouter;
