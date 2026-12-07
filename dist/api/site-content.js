"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const site_content_1 = require("../application/site-content");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const siteContentRouter = express_1.default.Router();
siteContentRouter
    .route("/")
    .get(site_content_1.getSiteContent)
    .put(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, site_content_1.updateSiteContent);
siteContentRouter
    .route("/reset")
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, site_content_1.resetSiteContent);
exports.default = siteContentRouter;
