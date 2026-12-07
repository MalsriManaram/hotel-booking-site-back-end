import express from "express";
import { deleteMyGuestAccount } from "../application/account";
import { isAuthenticated } from "./middlewares/authentication-middleware";

const accountRouter = express.Router();

accountRouter.route("/me").delete(isAuthenticated, deleteMyGuestAccount);

export default accountRouter;
