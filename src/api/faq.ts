import express from "express";
import {
  getPublicFaqs,
  getAdminFaqs,
  createFaq,
  updateFaq,
  deleteFaq,
} from "../application/faq";
import { isAuthenticated } from "./middlewares/authentication-middleware";
import { isAdmin } from "./middlewares/authorization-middleware";

const faqRouter = express.Router();

faqRouter.route("/admin").get(isAuthenticated, isAdmin, getAdminFaqs);
faqRouter
  .route("/")
  .get(getPublicFaqs)
  .post(isAuthenticated, isAdmin, createFaq);
faqRouter
  .route("/:id")
  .put(isAuthenticated, isAdmin, updateFaq)
  .delete(isAuthenticated, isAdmin, deleteFaq);

export default faqRouter;
