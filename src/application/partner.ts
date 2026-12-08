import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { clerkClient } from "@clerk/express";
import PartnerApplication from "../infrastructure/schemas/PartnerApplication";
import Hotel from "../infrastructure/schemas/Hotel";
import Booking from "../infrastructure/schemas/Booking";
import Offer from "../infrastructure/schemas/Offer";
import ValidationError from "../domain/errors/validation-error";
import NotFoundError from "../domain/errors/not-found-error";
import ForbiddenError from "../domain/errors/forbidden-error";
import {
  getUserRole,
  invalidateRoleCache,
} from "../api/middlewares/authorization-middleware";
import { escapeHtml, getMailTransporter } from "./contact";
import { removeHotelVector } from "./embedding";
import { invalidateHotelFiltersCache } from "./hotel-filters";
import { syncBookingLifecycleStatuses } from "./booking-helpers";
import {
  anonymizeGuestData,
  assertGuestAccountDeletable,
} from "./account";
import logger from "../infrastructure/logger";

const PartnerApplicationDTO = z.object({
  applicantName: z.string().trim().min(2, "Your name is required").max(120),
  applicantEmail: z
    .string()
    .trim()
    .email("Valid applicant email is required")
    .or(z.literal(""))
    .optional(),
  businessName: z.string().trim().min(2, "Hotel or business name is required").max(160),
  contactEmail: z.string().trim().email("Valid business email is required"),
  contactPhone: z.string().trim().min(7, "Valid phone number is required").max(30),
  whatsappNumber: z.string().trim().min(7, "Valid WhatsApp number is required").max(30),
  city: z.string().trim().min(2, "City is required").max(100),
  country: z.string().trim().max(100).optional().default(""),
  propertyCount: z.coerce.number().min(1).max(200).optional().default(1),
  notes: z.string().trim().max(1000).optional().default(""),
});

async function sendPartnerStatusEmail(opts: {
  to: string;
  businessName: string;
  status: "approved" | "rejected";
  reason?: string;
}) {
  const transporter = getMailTransporter();
  if (!transporter) return;

  const fromAddr = process.env.EMAIL_FROM || process.env.EMAIL_USER;
  const approved = opts.status === "approved";
  const subject = approved
    ? `Welcome to StayLux Partners — ${opts.businessName} Approved`
    : `StayLux Partner Application Update — ${opts.businessName}`;

  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;background:#f6f8fa;padding:24px;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 4px 14px rgba(0,0,0,0.06);">
      <div style="background:#000000;color:#ffffff;padding:20px 28px;">
        <h2 style="margin:0;color:#f7b436;">StayLux Partner Network</h2>
        <p style="margin:4px 0 0;font-size:14px;color:#d1d5db;">${
          approved ? "Application Approved" : "Application Status Update"
        }</p>
      </div>
      <div style="padding:24px 28px;color:#111827;line-height:1.6;">
        <p>Hello <strong>${escapeHtml(opts.businessName)}</strong> team,</p>
        ${
          approved
            ? `<p>Congratulations! Your StayLux Hotel Partner application has been approved. Sign in via the <strong>StayLux Become a Partner → Partner Portal Login</strong> page using your approved partner account to manage your properties, room categories, automatic &amp; manual room availability, hotel offers, and tracked net payouts.</p>`
            : `<p>Thank you for your interest in StayLux. Unfortunately, we could not approve your partner inquiry at this time.</p>${
                opts.reason
                  ? `<p><strong>Reason:</strong> ${escapeHtml(opts.reason)}</p>`
                  : ""
              }<p>You may update your details and submit a new partnership inquiry whenever ready.</p>`
        }
      </div>
    </div>
  </div>`;

  await transporter.sendMail({
    from: `"StayLux Partners" <${fromAddr}>`,
    to: opts.to,
    subject,
    html,
  });
}

export const getMyPartnerStatus = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const role = await getUserRole(req);
    const application = await PartnerApplication.findOne({ userId }).sort({
      createdAt: -1,
    });
    res.status(200).json({ role, application });
  } catch (error) {
    next(error);
  }
};

export const claimPartnerRole = async (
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

    if (existingRole === "admin") {
      throw new ForbiddenError("Admin accounts cannot switch to a Hotel Partner role.");
    }

    if (existingRole === "hotel_partner" || existingRole === "hotel") {
      res.status(200).json({
        role: "hotel_partner",
        message: "Hotel Partner account is active.",
      });
      return;
    }

    // Strictly prevent existing Traveler ("user") accounts from converting into partners
    if (
      existingRole === "user" ||
      user?.unsafeMetadata?.intendedRole === "user"
    ) {
      throw new ForbiddenError(
        "Traveler accounts cannot be converted into Hotel Partner accounts. Please sign out and register a separate Hotel Partner account."
      );
    }

    const existingBooking = await Booking.exists({ userId });
    if (existingBooking) {
      throw new ForbiddenError(
        "Accounts with guest travel bookings cannot be converted into Hotel Partner accounts."
      );
    }

    const intendedPartner =
      user?.unsafeMetadata?.intendedRole === "hotel_partner";
    const createdRecently =
      typeof user?.createdAt === "number" &&
      Date.now() - user.createdAt < 15 * 60 * 1000;

    if (!intendedPartner && !(createdRecently && !existingRole)) {
      throw new ForbiddenError(
        "Only newly registered Hotel Partner accounts can claim the Hotel Partner role."
      );
    }

    await clerkClient.users.updateUserMetadata(userId, {
      publicMetadata: {
        ...(user.publicMetadata || {}),
        role: "hotel_partner",
      },
      unsafeMetadata: {
        ...(user.unsafeMetadata || {}),
        intendedRole: "hotel_partner",
      },
    });
    invalidateRoleCache(userId);

    res.status(200).json({
      role: "hotel_partner",
      message: "Hotel Partner account activated!",
    });
  } catch (error) {
    next(error);
  }
};

export const submitPartnerApplication = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    if (!userId) {
      throw new ForbiddenError("Please sign in with your Partner account to submit an inquiry.");
    }

    const role = await getUserRole(req);
    if (role !== "hotel_partner") {
      throw new ForbiddenError(
        "Property partnership inquiries are available exclusively to signed-in Hotel Partner accounts."
      );
    }

    const parsed = PartnerApplicationDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const normalizedContactEmail = parsed.data.contactEmail.toLowerCase();
    const existingPending = await PartnerApplication.findOne({
      contactEmail: {
        $regex: new RegExp(
          `^${normalizedContactEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
          "i"
        ),
      },
      status: "pending",
    });
    if (existingPending) {
      throw new ValidationError(
        "A property partnership inquiry for this business email is already under review."
      );
    }

    const resolvedApplicantEmail =
      (parsed.data.applicantEmail || "").trim() || parsed.data.contactEmail;

    const created = await PartnerApplication.create({
      userId,
      ...parsed.data,
      applicantEmail: resolvedApplicantEmail,
      whatsappNumber: parsed.data.whatsappNumber.replace(/[^0-9+]/g, ""),
      status: "pending",
    });

    res.status(201).json({
      message:
        "Property partnership inquiry submitted! Our team will review your property details shortly.",
      application: created,
    });
  } catch (error) {
    next(error);
  }
};

export const getAllPartnerApplications = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const applications = await PartnerApplication.find().sort({ createdAt: -1 });
    res.status(200).json({ applications });
  } catch (error) {
    next(error);
  }
};

export const reviewPartnerApplication = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const { status, rejectionReason = "" } = req.body;
    const adminUserId = (req as any)?.auth?.userId;

    if (!["approved", "rejected"].includes(status)) {
      throw new ValidationError("Status must be 'approved' or 'rejected'");
    }

    const application = await PartnerApplication.findById(id);
    if (!application) {
      throw new NotFoundError("Partner application not found");
    }

    application.status = status;
    application.reviewedBy = adminUserId;
    application.reviewedAt = new Date();
    application.rejectionReason = status === "rejected" ? String(rejectionReason || "") : "";
    await application.save();

    let provisioningNote = "";
    if (status === "approved") {
      if (application.userId) {
        try {
          const user = await clerkClient.users.getUser(application.userId);
          const currentRole = user?.publicMetadata?.role;
          if (currentRole !== "admin") {
            await clerkClient.users.updateUserMetadata(application.userId, {
              publicMetadata: {
                ...(user.publicMetadata || {}),
                role: "hotel_partner",
                partnerBusinessName: application.businessName,
              },
            });
          }
          invalidateRoleCache(application.userId);
          provisioningNote = "Partner role enabled on existing account.";
        } catch (err: any) {
          logger.warn("Clerk role update warning:", err?.message ?? err);
        }
      } else {
        // Business inquiry without a linked guest user -> invite dedicated partner email via Clerk
        const inviteEmail = (
          application.contactEmail || application.applicantEmail || ""
        ).trim();
        if (inviteEmail) {
          try {
            const frontendUrl = (process.env.FRONTEND_URL || "")
              .split(",")[0]
              ?.trim()
              .replace(/\/+$/, "");
            await clerkClient.invitations.createInvitation({
              emailAddress: inviteEmail,
              publicMetadata: {
                role: "hotel_partner",
                partnerBusinessName: application.businessName,
              },
              ...(frontendUrl ? { redirectUrl: `${frontendUrl}/partner/sign-in` } : {}),
              ignoreExisting: false,
            });
            provisioningNote = `Partner invitation sent to ${inviteEmail}.`;
          } catch (err: any) {
            logger.warn("Clerk partner invitation skipped:", err?.message ?? err);
            provisioningNote = `Approved! Please invite or assign role 'hotel_partner' to ${inviteEmail} in Clerk.`;
          }
        }
      }
    }

    sendPartnerStatusEmail({
      to: application.contactEmail || application.applicantEmail,
      businessName: application.businessName,
      status,
      reason: application.rejectionReason,
    }).catch((err) =>
      logger.warn("Partner status email skipped:", err?.message ?? err)
    );

    res.status(200).json({
      message: provisioningNote
        ? `Partner application ${status}. ${provisioningNote}`
        : `Partner application ${status}`,
      application,
    });
  } catch (error) {
    next(error);
  }
};

export const revokePartnerAccess = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const application = await PartnerApplication.findById(id);
    if (!application) {
      throw new NotFoundError("Partner record not found");
    }

    if (application.userId) {
      try {
        const user = await clerkClient.users.getUser(application.userId);
        if (user?.publicMetadata?.role !== "admin") {
          await clerkClient.users.updateUserMetadata(application.userId, {
            publicMetadata: {
              ...(user.publicMetadata || {}),
              role: "user",
            },
          });
        }
        invalidateRoleCache(application.userId);
      } catch (err: any) {
        logger.warn("Clerk role revoke warning:", err?.message ?? err);
      }
    }

    application.status = "rejected";
    application.rejectionReason =
      req.body?.reason || "Partner access revoked by administrator";
    application.reviewedAt = new Date();
    application.reviewedBy = (req as any)?.auth?.userId;
    await application.save();

    res.status(200).json({
      message: "Partner access revoked",
      application,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteMyPartnerProfile = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const role = await getUserRole(req);
    const mode =
      req.body?.mode === "delete_account" ? "delete_account" : "close_partner";

    if (role === "admin") {
      throw new ForbiddenError("Admin accounts cannot be deleted here.");
    }

    const myHotels = await Hotel.find({ ownerId: userId }, { _id: 1, name: 1 });
    const hotelIds = myHotels.map((h) => h._id);

    if (hotelIds.length > 0) {
      await syncBookingLifecycleStatuses({ hotelId: { $in: hotelIds } });
      const now = new Date();

      const activeStays = await Booking.countDocuments({
        hotelId: { $in: hotelIds },
        status: { $in: ["Confirmed", "Checked_In", "Ongoing"] },
        departureDate: { $gte: now },
      });
      if (activeStays > 0) {
        throw new ValidationError(
          `Cannot close partner profile while ${activeStays} confirmed upcoming stay(s) exist at your properties.`
        );
      }

      const unsettledPayouts = await Booking.countDocuments({
        hotelId: { $in: hotelIds },
        payoutStatus: { $in: ["Escrow_Held", "Payable", "Overdue"] },
      });
      if (unsettledPayouts > 0) {
        throw new ValidationError(
          `Cannot close partner profile while ${unsettledPayouts} booking payout(s) are still pending settlement from StayLux Admin.`
        );
      }
    }

    if (mode === "delete_account") {
      await assertGuestAccountDeletable(userId);
    }

    // Release unpaid holds, archive/unlist properties, deactivate offers & vectors
    if (hotelIds.length > 0) {
      await Promise.all([
        Booking.updateMany(
          {
            hotelId: { $in: hotelIds },
            status: { $in: ["Pending_Payment", "Pending_Confirmation"] },
          },
          {
            $set: {
              status: "Canceled",
              paymentStatus: "Expired",
              payoutStatus: "Voided",
              commissionStatus: "Waived",
              canceledBy: "hotel",
              cancellationReason: "Hotel partner closed account",
            },
          }
        ),
        Hotel.updateMany(
          { _id: { $in: hotelIds } },
          {
            $set: {
              isListed: false,
              approvalStatus: "suspended",
              rejectionReason: "Partner closed profile",
              payoutBankDetails: {
                bankName: "",
                branchName: "",
                accountName: "",
                accountNumber: "",
                swiftCode: "",
              },
            },
          }
        ),
        Offer.updateMany(
          { hotelId: { $in: hotelIds } },
          { $set: { isActive: false } }
        ),
        ...hotelIds.map((hid) => removeHotelVector(String(hid)).catch(() => {})),
      ]);
      invalidateHotelFiltersCache();
    }

    await PartnerApplication.updateMany(
      { userId },
      {
        $set: {
          status: "rejected",
          rejectionReason: "Closed by hotel partner",
          reviewedAt: new Date(),
        },
      }
    );

    if (mode === "delete_account") {
      await anonymizeGuestData(userId);
      try {
        await clerkClient.users.deleteUser(userId);
      } catch (err: any) {
        logger.warn("Clerk partner account delete warning:", err?.message ?? err);
      }
      invalidateRoleCache(userId);
      res.status(200).json({
        message:
          "Your hotel listings have been closed and your entire StayLux account has been permanently deleted.",
        deletedAccount: true,
      });
      return;
    }

    // Downgrade Clerk role back to standard guest
    try {
      const user = await clerkClient.users.getUser(userId);
      if (user?.publicMetadata?.role !== "admin") {
        await clerkClient.users.updateUserMetadata(userId, {
          publicMetadata: {
            ...(user.publicMetadata || {}),
            role: "user",
          },
        });
      }
      invalidateRoleCache(userId);
    } catch (err: any) {
      logger.warn("Clerk partner close downgrade warning:", err?.message ?? err);
    }

    res.status(200).json({
      message:
        "Your Hotel Partner profile has been closed and all properties unlisted. Your standard guest login remains active.",
      deletedAccount: false,
    });
  } catch (error) {
    next(error);
  }
};
