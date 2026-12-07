import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { clerkClient } from "@clerk/express";
import PartnerApplication from "../infrastructure/schemas/PartnerApplication";
import ValidationError from "../domain/errors/validation-error";
import NotFoundError from "../domain/errors/not-found-error";
import {
  getUserRole,
  invalidateRoleCache,
} from "../api/middlewares/authorization-middleware";
import { escapeHtml, getMailTransporter } from "./contact";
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
            ? `<p>Congratulations! Your StayLux Hotel Partner account has been approved. Sign out and sign back in (or refresh your session) to open your <strong>Hotel Partner Portal</strong>, list your properties, manage room inventory, receive direct WhatsApp bookings, and launch hotel-exclusive offers.</p>`
            : `<p>Thank you for applying to StayLux. Unfortunately, we could not approve your partner application at this time.</p>${
                opts.reason
                  ? `<p><strong>Reason:</strong> ${escapeHtml(opts.reason)}</p>`
                  : ""
              }<p>You may update your details and re-apply whenever ready.</p>`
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

export const submitPartnerApplication = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any)?.auth?.userId;
    const role = await getUserRole(req);

    if (role === "hotel_partner") {
      throw new ValidationError("Your account is already an approved Hotel Partner.");
    }
    if (role === "admin") {
      throw new ValidationError("Admin accounts cannot submit partner applications.");
    }

    const existingPending = await PartnerApplication.findOne({
      userId,
      status: "pending",
    });
    if (existingPending) {
      throw new ValidationError(
        "You already have a pending partner application under review."
      );
    }

    const parsed = PartnerApplicationDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    let resolvedApplicantEmail = (parsed.data.applicantEmail || "").trim();
    if (!resolvedApplicantEmail) {
      try {
        const clerkUser = await clerkClient.users.getUser(userId);
        resolvedApplicantEmail =
          clerkUser?.emailAddresses?.[0]?.emailAddress || "";
      } catch {
        // Fallback to contact email
      }
    }
    if (!resolvedApplicantEmail) {
      resolvedApplicantEmail = parsed.data.contactEmail;
    }

    const created = await PartnerApplication.create({
      userId,
      ...parsed.data,
      applicantEmail: resolvedApplicantEmail,
      whatsappNumber: parsed.data.whatsappNumber.replace(/[^0-9+]/g, ""),
      status: "pending",
    });

    res.status(201).json({
      message: "Partner application submitted for admin review",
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

    if (status === "approved") {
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
      } catch (err: any) {
        logger.warn("Clerk role update warning:", err?.message ?? err);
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
      message: `Partner application ${status}`,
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
