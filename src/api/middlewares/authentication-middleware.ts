import { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";
import UnauthorizedError from "../../domain/errors/unauthorized-error";

export function getRequestUserId(req: Request): string | null {
  try {
    const authObj = getAuth(req);
    if (authObj?.userId) return authObj.userId;
  } catch {
    // Fallback to req.auth
  }
  const legacyUserId = (req as any)?.auth?.userId;
  return legacyUserId || null;
}

export const isAuthenticated = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const userId = getRequestUserId(req);
  if (!userId) {
    return next(new UnauthorizedError("Authentication required"));
  }
  // Ensure legacy (req as any).auth.userId is always populated for downstream handlers
  if (!(req as any).auth) {
    (req as any).auth = { userId };
  } else if (!(req as any).auth.userId) {
    (req as any).auth.userId = userId;
  }
  next();
};
