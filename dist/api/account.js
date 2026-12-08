"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const account_1 = require("../application/account");
const authentication_middleware_1 = require("./middlewares/authentication-middleware");
const accountRouter = express_1.default.Router();
accountRouter.route("/me").delete(authentication_middleware_1.isAuthenticated, account_1.deleteMyGuestAccount);
accountRouter
    .route("/claim-user-role")
    .post(authentication_middleware_1.isAuthenticated, account_1.claimUserRole);
exports.default = accountRouter;
