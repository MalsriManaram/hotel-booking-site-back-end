import express from "express";
import { claimUserRole, deleteMyGuestAccount } from "../application/account";
import { isAuthenticated } from "./middlewares/authentication-middleware";

const accountRouter = express.Router();

accountRouter.route("/me").delete(isAuthenticated, deleteMyGuestAccount);
accountRouter
  .route("/claim-user-role")
  .post(isAuthenticated, claimUserRole);

export default accountRouter;
