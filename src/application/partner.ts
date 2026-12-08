import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { clerkClient } from "@clerk/express";
import PartnerApplication from "../infrastructure/schemas/PartnerApplication";
import PartnerProfile from "../infrastructure/schemas/PartnerProfile";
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
  acceptedTerms: z.boolean().optional(),
});

const AdminManualPartnerDTO = z.object({
  businessName: z.string().trim().min(2, "Hotel or business name is required").max(160),
  contactName: z.string().trim().min(2, "Contact person name is required").max(120),
  contactEmail: z.string().trim().email("Valid partner email is required"),
  username: z.string().trim().max(64).optional().default(""),
  contactPhone: z.string().trim().max(30).optional().default(""),
  whatsappNumber: z.string().trim().max(30).optional().default(""),
  city: z.string().trim().max(100).optional().default(""),
  country: z.string().trim().max(100).optional().default(""),
  notes: z.string().trim().max(1000).optional().default(""),
});

const UpdatePartnerProfileDTO = z.object({
  businessName: z.string().trim().max(160).optional(),
  contactName: z.string().trim().max(120).optional(),
  contactEmail: z
    .string()
    .trim()
    .email("Valid email required")
    .or(z.literal(""))
    .optional(),
  contactPhone: z.string().trim().max(30).optional(),
  whatsappNumber: z.string().trim().max(30).optional(),
  city: z.string().trim().max(100).optional(),
  country: z.string().trim().max(100).optional(),
  mustChangePassword: z.boolean().optional(),
  payoutBankDetails: z
    .object({
      bankName: z.string().trim().max(120).optional().default(""),
      branchName: z.string().trim().max(120).optional().default(""),
      accountName: z.string().trim().max(120).optional().default(""),
      accountNumber: z.string().trim().max(64).optional().default(""),
      swiftCode: z.string().trim().max(32).optional().default(""),
    })
    .optional(),
});

function generateOneTimePassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const part = (len: number) =>
    Array.from(crypto.randomBytes(len))
      .map((b) => chars[b % chars.length])
      .join("");
  return `SLX-${part(4)}-${part(4)}!`;
}

function getPartnerLoginUrl(): string {
  const base =
    (process.env.FRONTEND_URL || "").split(",")[0]?.trim().replace(/\/+$/, "") ||
    "https://staylux-hotel-booking-system-malsri.netlify.app";
  return `${base}/partner/sign-in`;
}

async function sendPartnerStatusEmail(opts: {
  to: string;
  businessName: string;
  status: "approved" | "rejected";
  reason?: string;
}) {
  const transporter = getMailTransporter();
  if (!transporter || !opts.to) return false;

  const fromAddr = process.env.EMAIL_FROM || process.env.EMAIL_USER;
  const approved = opts.status === "approved";
  const loginUrl = getPartnerLoginUrl();
  const subject = approved
    ? `Welcome to StayLux Partners — ${opts.businessName} Approved`
    : `StayLux Partner Application Update — ${opts.businessName}`;

  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;background:#f6f8fa;padding:24px;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 4px 14px rgba(0,0,0,0.06);">
      <div style="background:#000000;color:#ffffff;padding:20px 28px;">
        <h2 style="margin:0;color:#f7b436;">StayLux Partner Network</h2>
        <p style="margin:4px 0 0;font-size:14px;color:#d1d5db;">${
          approved ? "Welcome — Partner Account Approved" : "Application Status Update"
        }</p>
      </div>
      <div style="padding:24px 28px;color:#111827;line-height:1.6;">
        <p>Hello <strong>${escapeHtml(opts.businessName)}</strong> team,</p>
        ${
          approved
            ? `<p>Congratulations! StayLux Admin has reviewed and approved your Hotel Partner application.</p>
               <p>You can now sign in to your dedicated <strong>Hotel Partner Portal</strong> using the same Google, Facebook, or email login you used to apply:</p>
               <p style="margin:18px 0;">
                 <a href="${escapeHtml(loginUrl)}" style="display:inline-block;background:#000000;color:#f7b436;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Sign In to Hotel Partner Portal</a>
               </p>
               <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:10px;padding:14px 16px;margin:16px 0;">
                 <p style="margin:0;font-weight:700;color:#92400e;">Important Next Step: Update Your Payout Bank Details</p>
                 <p style="margin:6px 0 0;font-size:13px;color:#78350f;">Please open the <strong>Profile &amp; Bank Details</strong> tab in your Partner Portal and add your hotel&apos;s payout bank account as soon as possible so StayLux Admin can transfer your scheduled net payouts.</p>
               </div>
               <p style="font-size:13px;color:#4b5563;">Note: New property listings and hotel detail edits go through StayLux Admin verification before going live. Live room availability updates apply immediately without waiting for approval.</p>`
            : `<p>Thank you for applying to StayLux. Unfortunately, we could not approve your partner application at this time.</p>${
                opts.reason
                  ? `<p><strong>Reason:</strong> ${escapeHtml(opts.reason)}</p>`
                  : ""
              }<p>You may update your details and submit a new acceptance form whenever ready.</p>`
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
  return true;
}

async function sendPartnerManualInviteEmail(opts: {
  to: string;
  contactName: string;
  businessName: string;
  loginIdentifier: string;
  oneTimePassword: string;
}) {
  const transporter = getMailTransporter();
  if (!transporter || !opts.to) return false;

  const fromAddr = process.env.EMAIL_FROM || process.env.EMAIL_USER;
  const loginUrl = getPartnerLoginUrl();

  const html = `
  <div style="font-family:system-ui,-apple-system,sans-serif;background:#f6f8fa;padding:24px;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 4px 14px rgba(0,0,0,0.06);">
      <div style="background:#000000;color:#ffffff;padding:20px 28px;">
        <h2 style="margin:0;color:#f7b436;">Welcome to StayLux Partners</h2>
        <p style="margin:4px 0 0;font-size:14px;color:#d1d5db;">Your Hotel Partner Account Is Ready</p>
      </div>
      <div style="padding:24px 28px;color:#111827;line-height:1.6;">
        <p>Hello <strong>${escapeHtml(opts.contactName)}</strong>,</p>
        <p>StayLux Admin has created your dedicated Hotel Partner account for <strong>${escapeHtml(opts.businessName)}</strong>.</p>
        <div style="background:#f3f4f6;border:1px solid #d1d5db;border-radius:10px;padding:16px;margin:16px 0;">
          <p style="margin:0 0 6px;font-size:13px;"><strong>Login Username / Email:</strong> <code style="font-size:14px;">${escapeHtml(opts.loginIdentifier)}</code></p>
          <p style="margin:0;font-size:13px;"><strong>One-Time Password:</strong> <code style="font-size:15px;font-weight:700;color:#000;">${escapeHtml(opts.oneTimePassword)}</code></p>
        </div>
        <p style="margin:18px 0;">
          <a href="${escapeHtml(loginUrl)}" style="display:inline-block;background:#000000;color:#f7b436;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Sign In to Partner Portal</a>
        </p>
        <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:10px;padding:14px 16px;margin:16px 0;">
          <p style="margin:0;font-weight:700;color:#92400e;">Recommended First Steps After Login:</p>
          <ul style="margin:6px 0 0;padding-left:18px;font-size:13px;color:#78350f;">
            <li>Change your One-Time Password from your Account Security menu.</li>
            <li>Open <strong>Profile &amp; Bank Details</strong> and add your hotel&apos;s payout bank account as soon as possible to receive scheduled net payouts.</li>
            <li>Submit your property details for StayLux Admin verification (live room availability updates apply immediately).</li>
          </ul>
        </div>
      </div>
    </div>
  </div>`;

  await transporter.sendMail({
    from: `"StayLux Partners" <${fromAddr}>`,
    to: opts.to,
    subject: `Welcome to StayLux Partners — Your Login & One-Time Password (${opts.businessName})`,
    html,
  });
  return true;
}

async function ensurePartnerProfileDoc(
  userId: string,
  defaults?: Partial<{
    businessName: string;
    contactName: string;
    contactEmail: string;
    contactPhone: string;
    whatsappNumber: string;
    city: string;
    country: string;
    onboardingSource: "admin_manual" | "self_registered";
    mustChangePassword: boolean;
  }>
) {
  let profile = await PartnerProfile.findOne({ userId });
  if (!profile) {
    const app = await PartnerApplication.findOne({ userId }).sort({ createdAt: -1 });
    const firstHotel = await Hotel.findOne({ ownerId: userId }).sort({ createdAt: 1 });
    profile = await PartnerProfile.create({
      userId,
      businessName: defaults?.businessName || app?.businessName || firstHotel?.name || "",
      contactName: defaults?.contactName || app?.applicantName || "",
      contactEmail: defaults?.contactEmail || app?.contactEmail || firstHotel?.contactEmail || "",
      contactPhone: defaults?.contactPhone || app?.contactPhone || firstHotel?.contactPhone || "",
      whatsappNumber:
        defaults?.whatsappNumber || app?.whatsappNumber || firstHotel?.whatsappNumber || "",
      city: defaults?.city || app?.city || "",
      country: defaults?.country || app?.country || "",
      payoutBankDetails: firstHotel?.payoutBankDetails?.accountNumber
        ? {
            bankName: firstHotel.payoutBankDetails.bankName || "",
            branchName: firstHotel.payoutBankDetails.branchName || "",
            accountName: firstHotel.payoutBankDetails.accountName || "",
            accountNumber: firstHotel.payoutBankDetails.accountNumber || "",
            swiftCode: firstHotel.payoutBankDetails.swiftCode || "",
          }
        : {
            bankName: "",
            branchName: "",
            accountName: "",
            accountNumber: "",
            swiftCode: "",
          },
      onboardingSource: defaults?.onboardingSource || "self_registered",
      mustChangePassword: Boolean(defaults?.mustChangePassword),
      bankDetailsUpdatedAt: firstHotel?.payoutBankDetails?.accountNumber
        ? new Date()
        : null,
    });
  }
  return profile;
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
    const profile =
      role === "hotel_partner"
        ? await ensurePartnerProfileDoc(userId)
        : await PartnerProfile.findOne({ userId });
    res.status(200).json({ role, application, profile });
  } catch (error) {
    next(error);
  }
};

export const getMyPartnerProfile = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const profile = await ensurePartnerProfileDoc(userId);
    res.status(200).json({ profile });
  } catch (error) {
    next(error);
  }
};

export const updateMyPartnerProfile = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const parsed = UpdatePartnerProfileDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const profile = await ensurePartnerProfileDoc(userId);
    const data = parsed.data;

    if (typeof data.businessName === "string") profile.businessName = data.businessName;
    if (typeof data.contactName === "string") profile.contactName = data.contactName;
    if (typeof data.contactEmail === "string") profile.contactEmail = data.contactEmail;
    if (typeof data.contactPhone === "string") profile.contactPhone = data.contactPhone;
    if (typeof data.whatsappNumber === "string") {
      profile.whatsappNumber = data.whatsappNumber.replace(/[^0-9+]/g, "");
    }
    if (typeof data.city === "string") profile.city = data.city;
    if (typeof data.country === "string") profile.country = data.country;
    if (typeof data.mustChangePassword === "boolean") {
      profile.mustChangePassword = data.mustChangePassword;
    }

    if (data.payoutBankDetails) {
      profile.payoutBankDetails = {
        bankName: data.payoutBankDetails.bankName || "",
        branchName: data.payoutBankDetails.branchName || "",
        accountName: data.payoutBankDetails.accountName || "",
        accountNumber: data.payoutBankDetails.accountNumber || "",
        swiftCode: data.payoutBankDetails.swiftCode || "",
      };
      if (data.payoutBankDetails.accountNumber) {
        profile.bankDetailsUpdatedAt = new Date();
      }

      // Sync partner profile payout bank details across all owned hotels so Admin Finance always sees the latest bank account
      if (data.payoutBankDetails.accountNumber) {
        await Hotel.updateMany(
          { ownerId: userId },
          { $set: { payoutBankDetails: profile.payoutBankDetails } }
        );
      }
    }

    await profile.save();
    res.status(200).json({
      message: "Partner profile & payout bank details saved!",
      profile,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Marks a brand-new OAuth/email partner signup as a pending partner applicant
 * (does NOT auto-approve as hotel_partner; Admin must approve their acceptance form first).
 */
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
      throw new ForbiddenError("Admin accounts cannot apply as a Hotel Partner.");
    }

    if (existingRole === "hotel_partner" || existingRole === "hotel") {
      await ensurePartnerProfileDoc(userId);
      res.status(200).json({
        role: "hotel_partner",
        status: "approved",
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
        "Traveler accounts cannot be converted into Hotel Partner accounts. Please sign out and sign in or register with a separate business account."
      );
    }

    const existingBooking = await Booking.exists({ userId });
    if (existingBooking) {
      throw new ForbiddenError(
        "Accounts with personal travel bookings cannot be converted into Hotel Partner accounts."
      );
    }

    // Tag as pending partner applicant so SiteConfigSync does not stamp "user"
    if (user?.unsafeMetadata?.intendedRole !== "hotel_partner") {
      await clerkClient.users.updateUserMetadata(userId, {
        unsafeMetadata: {
          ...(user.unsafeMetadata || {}),
          intendedRole: "hotel_partner",
        },
      });
    }

    const application = await PartnerApplication.findOne({ userId }).sort({
      createdAt: -1,
    });

    res.status(200).json({
      role: "pending_partner",
      status: application?.status || "needs_acceptance_form",
      application,
      message:
        "Please complete the Hotel Partner Acceptance Form for StayLux Admin review.",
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
      throw new ForbiddenError(
        "Please sign in via Google, Facebook, or Email on the Partner Portal to submit the acceptance form."
      );
    }

    const user = await clerkClient.users.getUser(userId);
    const existingRole = user?.publicMetadata?.role;

    if (existingRole === "admin") {
      throw new ForbiddenError("Admin accounts cannot submit partner applications.");
    }

    // Block already-locked normal Traveler accounts from converting into hotel partners
    if (
      existingRole === "user" ||
      user?.unsafeMetadata?.intendedRole === "user"
    ) {
      throw new ForbiddenError(
        "Traveler accounts cannot register as Hotel Partners. Please sign out and register a separate Hotel Partner account."
      );
    }

    if (existingRole !== "hotel_partner" && existingRole !== "hotel") {
      const existingBooking = await Booking.exists({ userId });
      if (existingBooking) {
        throw new ForbiddenError(
          "Accounts with guest travel bookings cannot register as Hotel Partners."
        );
      }
    }

    const existingPending = await PartnerApplication.findOne({
      userId,
      status: "pending",
    });
    if (existingPending) {
      throw new ValidationError(
        "You already have a Partner Acceptance Form pending StayLux Admin review."
      );
    }

    const parsed = PartnerApplicationDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    if (parsed.data.acceptedTerms === false) {
      throw new ValidationError(
        "You must accept the StayLux Hotel Partner Terms, Bank-Transfer Mediation, and Refund Policy to continue."
      );
    }

    const clerkEmail = user?.emailAddresses?.[0]?.emailAddress || "";
    const resolvedApplicantEmail =
      (parsed.data.applicantEmail || "").trim() ||
      clerkEmail ||
      parsed.data.contactEmail;

    // Ensure unsafeMetadata marks this account as partner applicant while awaiting Admin review
    if (
      existingRole !== "hotel_partner" &&
      existingRole !== "hotel" &&
      user?.unsafeMetadata?.intendedRole !== "hotel_partner"
    ) {
      await clerkClient.users.updateUserMetadata(userId, {
        unsafeMetadata: {
          ...(user.unsafeMetadata || {}),
          intendedRole: "hotel_partner",
        },
      });
    }

    const created = await PartnerApplication.create({
      userId,
      applicantName: parsed.data.applicantName,
      applicantEmail: resolvedApplicantEmail,
      businessName: parsed.data.businessName,
      contactEmail: parsed.data.contactEmail,
      contactPhone: parsed.data.contactPhone,
      whatsappNumber: parsed.data.whatsappNumber.replace(/[^0-9+]/g, ""),
      city: parsed.data.city,
      country: parsed.data.country,
      propertyCount: parsed.data.propertyCount,
      notes: parsed.data.notes,
      status: "pending",
    });

    res.status(201).json({
      message:
        "Partner Acceptance Form submitted! Once StayLux Admin approves your application, you will receive a welcome email to sign in and update your bank details.",
      application: created,
    });
  } catch (error) {
    next(error);
  }
};

export const createPartnerManuallyAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const adminUserId = (req as any)?.auth?.userId;
    const parsed = AdminManualPartnerDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    const data = parsed.data;
    const oneTimePassword = generateOneTimePassword();

    const baseSlug = (data.username || data.businessName || data.contactEmail.split("@")[0])
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 22);
    const uniqueSuffix = crypto.randomBytes(2).toString("hex");
    const username = data.username
      ? baseSlug
      : `partner_${baseSlug || "hotel"}_${uniqueSuffix}`;

    const nameParts = data.contactName.split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || data.businessName.split(" ")[0] || "Hotel";
    const lastName = nameParts.slice(1).join(" ") || "Partner";

    let createdClerkUser: any = null;
    let loginIdentifier = data.contactEmail;

    // Try creating with emailAddress + username first; fallback to username-only if Clerk Dashboard disables direct email_address creation
    try {
      createdClerkUser = await clerkClient.users.createUser({
        emailAddress: [data.contactEmail],
        username,
        firstName,
        lastName,
        password: oneTimePassword,
        publicMetadata: {
          role: "hotel_partner",
          partnerBusinessName: data.businessName,
          mustChangePassword: true,
        },
        unsafeMetadata: {
          intendedRole: "hotel_partner",
        },
        skipPasswordChecks: true,
      });
      loginIdentifier = `${data.contactEmail} (or username: ${username})`;
    } catch (firstErr: any) {
      const paramErr = Array.isArray(firstErr?.errors)
        ? firstErr.errors.some(
            (e: any) =>
              e?.meta?.paramName === "email_address" || e?.code === "form_param_unknown"
          )
        : false;
      if (!paramErr) {
        const msg =
          firstErr?.errors?.[0]?.longMessage ||
          firstErr?.errors?.[0]?.message ||
          firstErr?.message ||
          "Failed to create Clerk partner account";
        throw new ValidationError(msg);
      }

      createdClerkUser = await clerkClient.users.createUser({
        username,
        firstName,
        lastName,
        password: oneTimePassword,
        publicMetadata: {
          role: "hotel_partner",
          partnerBusinessName: data.businessName,
          mustChangePassword: true,
        },
        unsafeMetadata: {
          intendedRole: "hotel_partner",
        },
        skipPasswordChecks: true,
      });
      loginIdentifier = username;
    }

    const userId = createdClerkUser.id;
    invalidateRoleCache(userId);

    const [application, profile] = await Promise.all([
      PartnerApplication.create({
        userId,
        applicantName: data.contactName,
        applicantEmail: data.contactEmail,
        businessName: data.businessName,
        contactEmail: data.contactEmail,
        contactPhone: data.contactPhone || "",
        whatsappNumber: (data.whatsappNumber || "").replace(/[^0-9+]/g, ""),
        city: data.city || "",
        country: data.country || "",
        propertyCount: 1,
        notes: data.notes || "Created manually by StayLux Admin with One-Time Password",
        status: "approved",
        reviewedBy: adminUserId,
        reviewedAt: new Date(),
      }),
      ensurePartnerProfileDoc(userId, {
        businessName: data.businessName,
        contactName: data.contactName,
        contactEmail: data.contactEmail,
        contactPhone: data.contactPhone,
        whatsappNumber: data.whatsappNumber,
        city: data.city,
        country: data.country,
        onboardingSource: "admin_manual",
        mustChangePassword: true,
      }),
    ]);

    let emailSent = false;
    try {
      emailSent = await sendPartnerManualInviteEmail({
        to: data.contactEmail,
        contactName: data.contactName,
        businessName: data.businessName,
        loginIdentifier,
        oneTimePassword,
      });
    } catch (err: any) {
      logger.warn("Manual partner welcome email skipped:", err?.message ?? err);
    }

    res.status(201).json({
      message: emailSent
        ? `Hotel Partner "${data.businessName}" created and welcome email with One-Time Password sent to ${data.contactEmail}.`
        : `Hotel Partner "${data.businessName}" created! Share the One-Time Password below with the partner.`,
      partner: {
        id: userId,
        username: createdClerkUser.username || username,
        email: data.contactEmail,
        businessName: data.businessName,
        contactName: data.contactName,
      },
      loginIdentifier,
      oneTimePassword,
      emailSent,
      application,
      profile,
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

export const getClerkPartnerUsers = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const resp = await clerkClient.users.getUserList({ limit: 100 });
    const partners = (resp.data || [])
      .filter((u: any) => {
        const role = u?.publicMetadata?.role;
        return role === "hotel_partner" || role === "hotel";
      })
      .map((u: any) => ({
        id: u.id,
        name:
          [u.firstName, u.lastName].filter(Boolean).join(" ").trim() ||
          u.username ||
          "Hotel Partner",
        username: u.username || "",
        email: u.emailAddresses?.[0]?.emailAddress || "",
        businessName: String(u?.publicMetadata?.partnerBusinessName || ""),
      }));
    res.status(200).json({ partners });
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
          await ensurePartnerProfileDoc(application.userId, {
            businessName: application.businessName,
            contactName: application.applicantName,
            contactEmail: application.contactEmail || application.applicantEmail,
            contactPhone: application.contactPhone,
            whatsappNumber: application.whatsappNumber,
            city: application.city,
            country: application.country,
            onboardingSource: "self_registered",
          });
          provisioningNote =
            "Partner account approved, Partner Profile created, and welcome email queued.";
        } catch (err: any) {
          logger.warn("Clerk role update warning:", err?.message ?? err);
        }
      } else {
        const inviteEmail = (
          application.contactEmail || application.applicantEmail || ""
        ).trim();
        if (inviteEmail) {
          try {
            const loginUrl = getPartnerLoginUrl();
            await clerkClient.invitations.createInvitation({
              emailAddress: inviteEmail,
              publicMetadata: {
                role: "hotel_partner",
                partnerBusinessName: application.businessName,
              },
              redirectUrl: loginUrl,
              ignoreExisting: false,
            });
            provisioningNote = `Partner invitation sent to ${inviteEmail}.`;
          } catch (err: any) {
            logger.warn("Clerk partner invitation skipped:", err?.message ?? err);
            provisioningNote = `Approved! Welcome email sent to ${inviteEmail}.`;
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

      // Suspend the revoked partner's hotels and deactivate hotel-specific offers so no new bookings arrive
      const revokedHotels = await Hotel.find(
        { ownerId: application.userId },
        { _id: 1 }
      );
      if (revokedHotels.length > 0) {
        const revokedIds = revokedHotels.map((h) => h._id);
        await Promise.all([
          Hotel.updateMany(
            { _id: { $in: revokedIds } },
            {
              $set: {
                isListed: false,
                approvalStatus: "suspended",
                rejectionReason:
                  req.body?.reason || "Partner access revoked by administrator",
              },
            }
          ),
          Offer.updateMany(
            { hotelId: { $in: revokedIds } },
            { $set: { isActive: false } }
          ),
          ...revokedIds.map((hid) => removeHotelVector(String(hid)).catch(() => {})),
        ]);
        invalidateHotelFiltersCache();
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

export const deletePartnerApplicationAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;
    const application: any = await PartnerApplication.findById(id);
    if (!application) {
      throw new NotFoundError("Partner application not found");
    }
    if (application.status === "approved") {
      throw new ValidationError(
        "Revoke active partner access first before deleting this application record."
      );
    }

    await PartnerApplication.findByIdAndDelete(id);
    res.status(200).json({
      message: `Deleted partner application for ${application.businessName || application.applicantName}`,
      applicationId: String(id),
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

    await Promise.all([
      PartnerApplication.updateMany(
        { userId },
        {
          $set: {
            status: "rejected",
            rejectionReason: "Closed by hotel partner",
            reviewedAt: new Date(),
          },
        }
      ),
      PartnerProfile.deleteOne({ userId }),
    ]);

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
        "Your Hotel Partner profile has been closed and all property listings are now unlisted.",
      deletedAccount: false,
    });
  } catch (error) {
    next(error);
  }
};
