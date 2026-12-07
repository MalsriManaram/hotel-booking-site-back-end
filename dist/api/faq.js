"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const faq_1 = require("../application/faq");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const authorization_middleware_1 = require("./middlewares/authorization-middleware");
const security_middleware_1 = require("./middlewares/security-middleware");
const faqRouter = express_1.default.Router();
faqRouter.route("/admin").get(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, faq_1.getAdminFaqs);
faqRouter
    .route("/")
    .get(faq_1.getPublicFaqs)
    .post(authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, faq_1.createFaq);
faqRouter
    .route("/:id")
    .put((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, faq_1.updateFaq)
    .delete((0, security_middleware_1.validateObjectId)("id"), authentication_middleware_1.isAuthenticated, authorization_middleware_1.isAdmin, faq_1.deleteFaq);
exports.default = faqRouter;
