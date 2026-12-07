import { Request, Response, NextFunction } from "express";
import logger from "../../infrastructure/logger";

const GlobalErrorHandlingMiddleware = (
  error: any,
  _req: Request,
  res: Response,
  _next: NextFunction
) => {
  logger.error("Unhandled API error:", error);

  if (error?.name === "NotFoundError") {
    res.status(404).json({ message: error.message });
    return;
  }

  if (error?.name === "ValidationError") {
    res.status(400).json({ message: error.message });
    return;
  }

  if (error?.name === "CastError") {
    res.status(400).json({ message: "Invalid identifier format" });
    return;
  }

  if (error?.code === 11000) {
    res.status(409).json({ message: "Resource already exists" });
    return;
  }

  if (error?.name === "UnauthorizedError") {
    res.status(401).json({ message: error.message });
    return;
  }

  if (
    error?.name === "ForbiddenError" ||
    error?.message === "Origin not allowed by CORS"
  ) {
    res.status(403).json({ message: error.message || "Forbidden" });
    return;
  }

  if (error?.status === 413 || error?.type === "entity.too.large") {
    res.status(413).json({ message: "Request payload too large" });
    return;
  }

  res.status(500).json({ message: "Internal server error" });
};

export default GlobalErrorHandlingMiddleware;
