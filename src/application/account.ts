import { Request, Response, NextFunction } from "express";
import { clerkClient } from "@clerk/express";
import Booking from "../infrastructure/schemas/Booking";
import Wishlist from "../infrastructure/schemas/Wishlist";
import Review from "../infrastructure/schemas/Review";
import { getUserRole, invalidateRoleCache } from "../api/middlewares/authorization-middleware";
import { syncBookingLifecycleStatuses } from "./booking-helpers";
import ValidationError from "../domain/errors/validation-error";
import ForbiddenError from "../domain/errors/forbidden-error";
import logger from "../infrastructure/logger";

export async function assertGuestAccountDeletable(userId: string) {
  await syncBookingLifecycleStatuses({ userId });
  const now = new Date();

  const activeUpcoming = await Booking.countDocuments({
    userId,
    status: { $in: ["Confirmed", "Checked_In", "Ongoing"] },
    departureDate: { $gte: now },
  });
  if (activeUpcoming > 0) {
    throw new ValidationError(
      `You have ${activeUpcoming} active or upcoming confirmed booking(s). Please complete or cancel them before deleting your profile.`
    );
  }

  const pendingRefunds = await Booking.countDocuments({
    userId,
    refundStatus: "Refund_Pending",
  });
  if (pendingRefunds > 0) {
    throw new ValidationError(
      `You have ${pendingRefunds} pending bank refund(s). Please wait until StayLux Admin completes your refund before deleting your profile.`
    );
  }
}

export async function anonymizeGuestData(userId: string) {
  // Release any unpaid pending bank transfer holds
  await Booking.updateMany(
    {
      userId,
      status: { $in: ["Pending_Payment", "Pending_Confirmation"] },
    },
    {
      $set: {
        status: "Canceled",
        paymentStatus: "Expired",
        payoutStatus: "Voided",
        commissionStatus: "Waived",
        canceledBy: "guest",
        cancellationReason: "Account deleted by user",
      },
    }
  );

  // Anonymize PII on historical bookings while preserving accounting records
  await Booking.updateMany(
    { userId },
    {
      $set: {
        firstName: "Deleted",
        lastName: "Guest",
        email: "deleted@anonymized.local",
        phone: "REDACTED",
        specialRequests: "",
        paymentProofImage: "",
        refundBankDetails: null,
        whatsappOrderUrl: "",
      },
    }
  );

  await Promise.all([
    Wishlist.deleteMany({ userId }),
    Review.updateMany(
      { userId },
      { $set: { userName: "Deleted Guest", userAvatar: "" } }
    ),
  ]);
}

export const deleteMyGuestAccount = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const role = await getUserRole(req);

    if (role === "admin") {
      throw new ForbiddenError(
        "Administrator accounts cannot be self-deleted from the guest portal."
      );
    }
    if (role === "hotel_partner") {
      throw new ValidationError(
        "Hotel Partner accounts must be closed or deleted from the Hotel Partner Portal (Account & Offboarding tab)."
      );
    }

    await assertGuestAccountDeletable(userId);
    await anonymizeGuestData(userId);

    try {
      await clerkClient.users.deleteUser(userId);
    } catch (err: any) {
      logger.warn("Clerk user delete warning:", err?.message ?? err);
    }
    invalidateRoleCache(userId);

    res.status(200).json({
      message:
        "Your StayLux profile has been permanently deleted and personal data anonymized.",
    });
  } catch (error) {
    next(error);
  }
};

export const claimUserRole = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    if (!userId) {
      throw new ForbiddenError("Authentication required");
    }

    const user = await clerkClient.users.getUser(userId);
    const existingRole = user?.publicMetadata?.role;

    if (
      existingRole === "admin" ||
      existingRole === "hotel_partner" ||
      existingRole === "hotel"
    ) {
      res.status(200).json({ role: existingRole });
      return;
    }

    // Do not stamp "user" if this account was just created on /partner/sign-up
    if (user?.unsafeMetadata?.intendedRole === "hotel_partner") {
      res.status(200).json({ role: "pending_partner" });
      return;
    }

    if (existingRole !== "user") {
      await clerkClient.users.updateUserMetadata(userId, {
        publicMetadata: {
          ...(user.publicMetadata || {}),
          role: "user",
        },
      });
      invalidateRoleCache(userId);
    }

    res.status(200).json({ role: "user" });
  } catch (error) {
    next(error);
  }
};
