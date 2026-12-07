import { Request, Response, NextFunction } from "express";
import { clerkClient, getAuth } from "@clerk/express";
import ForbiddenError from "../../domain/errors/forbidden-error";
import UnauthorizedError from "../../domain/errors/unauthorized-error";
import { getRequestUserId } from "./authentication-middleware";

export type AppRole = "admin" | "hotel_partner" | "user";

// Short-lived cache for Clerk publicMetadata role lookups when JWT claims omit metadata
const roleCache = new Map<string, { role: AppRole; expiresAt: number }>();
const CACHE_TTL_MS = 60_000;

export function invalidateRoleCache(userId: string) {
  if (userId) roleCache.delete(userId);
}

function normalizeRole(raw: unknown): AppRole | null {
  if (raw === "admin") return "admin";
  if (raw === "hotel_partner" || raw === "hotel") return "hotel_partner";
  if (raw === "user") return "user";
  return null;
}

export const getUserRole = async (req: Request): Promise<AppRole> => {
  let auth: any = (req as any)?.auth;
  try {
    const clerkAuth = getAuth(req);
    if (clerkAuth?.userId) auth = clerkAuth;
  } catch {
    // fallback to req.auth
  }
  const userId: string | undefined = auth?.userId || getRequestUserId(req) || undefined;
  if (!userId) return "user";

  const claims = auth?.sessionClaims;
  const claimRole =
    normalizeRole(claims?.metadata?.role) ||
    normalizeRole(claims?.publicMetadata?.role) ||
    normalizeRole(claims?.role);

  if (claimRole === "admin" || claimRole === "hotel_partner") {
    return claimRole;
  }

  const cached = roleCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.role;
  }

  try {
    const user = await clerkClient.users.getUser(userId);
    const resolved = normalizeRole(user?.publicMetadata?.role) || "user";
    roleCache.set(userId, {
      role: resolved,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return resolved;
  } catch {
    return "user";
  }
};

export const checkIsAdminRequest = async (req: Request): Promise<boolean> => {
  const role = await getUserRole(req);
  return role === "admin";
};

export const checkIsHotelPartnerRequest = async (
  req: Request
): Promise<boolean> => {
  const role = await getUserRole(req);
  return role === "hotel_partner";
};

export const isAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = getRequestUserId(req);
    if (!userId) {
      return next(new UnauthorizedError("Authentication required"));
    }

    const adminAllowed = await checkIsAdminRequest(req);
    if (!adminAllowed) {
      return next(new ForbiddenError("Admin privileges required"));
    }

    next();
  } catch (error) {
    next(error);
  }
};

export const isHotelPartner = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = getRequestUserId(req);
    if (!userId) {
      return next(new UnauthorizedError("Authentication required"));
    }

    const role = await getUserRole(req);
    if (role !== "hotel_partner" && role !== "admin") {
      return next(new ForbiddenError("Hotel partner privileges required"));
    }

    next();
  } catch (error) {
    next(error);
  }
};

export const isAdminOrPartner = isHotelPartner;
