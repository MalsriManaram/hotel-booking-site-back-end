"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteMyPartnerProfile = exports.deletePartnerApplicationAdmin = exports.revokePartnerAccess = exports.reviewPartnerApplication = exports.getClerkPartnerUsers = exports.getAllPartnerApplications = exports.createPartnerManuallyAdmin = exports.submitPartnerApplication = exports.claimPartnerRole = exports.updateMyPartnerProfile = exports.getMyPartnerProfile = exports.getMyPartnerStatus = void 0;
const crypto_1 = __importDefault(require("crypto"));
const zod_1 = require("zod");
const express_1 = require("@clerk/express");
const PartnerApplication_1 = __importDefault(require("../infrastructure/schemas/PartnerApplication"));
const PartnerProfile_1 = __importDefault(require("../infrastructure/schemas/PartnerProfile"));
const Hotel_1 = __importDefault(require("../infrastructure/schemas/Hotel"));
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const Offer_1 = __importDefault(require("../infrastructure/schemas/Offer"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const forbidden_error_1 = __importDefault(require("../domain/errors/forbidden-error"));
const authorization_middleware_1 = require("../api/middlewares/authorization-middleware");
const contact_1 = require("./contact");
const embedding_1 = require("./embedding");
const hotel_filters_1 = require("./hotel-filters");
const booking_helpers_1 = require("./booking-helpers");
const account_1 = require("./account");
const logger_1 = __importDefault(require("../infrastructure/logger"));
const PartnerApplicationDTO = zod_1.z.object({
    applicantName: zod_1.z.string().trim().min(2, "Your name is required").max(120),
    applicantEmail: zod_1.z
        .string()
        .trim()
        .email("Valid applicant email is required")
        .or(zod_1.z.literal(""))
        .optional(),
    businessName: zod_1.z.string().trim().min(2, "Hotel or business name is required").max(160),
    contactEmail: zod_1.z.string().trim().email("Valid business email is required"),
    contactPhone: zod_1.z.string().trim().min(7, "Valid phone number is required").max(30),
    whatsappNumber: zod_1.z.string().trim().min(7, "Valid WhatsApp number is required").max(30),
    city: zod_1.z.string().trim().min(2, "City is required").max(100),
    country: zod_1.z.string().trim().max(100).optional().default(""),
    propertyCount: zod_1.z.coerce.number().min(1).max(200).optional().default(1),
    notes: zod_1.z.string().trim().max(1000).optional().default(""),
    acceptedTerms: zod_1.z.boolean().optional(),
});
const AdminManualPartnerDTO = zod_1.z.object({
    businessName: zod_1.z.string().trim().min(2, "Hotel or business name is required").max(160),
    contactName: zod_1.z.string().trim().min(2, "Contact person name is required").max(120),
    contactEmail: zod_1.z.string().trim().email("Valid partner email is required"),
    username: zod_1.z.string().trim().max(64).optional().default(""),
    contactPhone: zod_1.z.string().trim().max(30).optional().default(""),
    whatsappNumber: zod_1.z.string().trim().max(30).optional().default(""),
    city: zod_1.z.string().trim().max(100).optional().default(""),
    country: zod_1.z.string().trim().max(100).optional().default(""),
    notes: zod_1.z.string().trim().max(1000).optional().default(""),
});
const UpdatePartnerProfileDTO = zod_1.z.object({
    businessName: zod_1.z.string().trim().max(160).optional(),
    contactName: zod_1.z.string().trim().max(120).optional(),
    contactEmail: zod_1.z
        .string()
        .trim()
        .email("Valid email required")
        .or(zod_1.z.literal(""))
        .optional(),
    contactPhone: zod_1.z.string().trim().max(30).optional(),
    whatsappNumber: zod_1.z.string().trim().max(30).optional(),
    city: zod_1.z.string().trim().max(100).optional(),
    country: zod_1.z.string().trim().max(100).optional(),
    mustChangePassword: zod_1.z.boolean().optional(),
    payoutBankDetails: zod_1.z
        .object({
        bankName: zod_1.z.string().trim().max(120).optional().default(""),
        branchName: zod_1.z.string().trim().max(120).optional().default(""),
        accountName: zod_1.z.string().trim().max(120).optional().default(""),
        accountNumber: zod_1.z.string().trim().max(64).optional().default(""),
        swiftCode: zod_1.z.string().trim().max(32).optional().default(""),
    })
        .optional(),
});
function generateOneTimePassword() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const part = (len) => Array.from(crypto_1.default.randomBytes(len))
        .map((b) => chars[b % chars.length])
        .join("");
    return `SLX-${part(4)}-${part(4)}!`;
}
function getPartnerLoginUrl() {
    const base = (process.env.FRONTEND_URL || "").split(",")[0]?.trim().replace(/\/+$/, "") ||
        "https://staylux-hotel-booking-system-malsri.netlify.app";
    return `${base}/partner/sign-in`;
}
async function sendPartnerStatusEmail(opts) {
    const transporter = (0, contact_1.getMailTransporter)();
    if (!transporter || !opts.to)
        return false;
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
        <p style="margin:4px 0 0;font-size:14px;color:#d1d5db;">${approved ? "Welcome — Partner Account Approved" : "Application Status Update"}</p>
      </div>
      <div style="padding:24px 28px;color:#111827;line-height:1.6;">
        <p>Hello <strong>${(0, contact_1.escapeHtml)(opts.businessName)}</strong> team,</p>
        ${approved
        ? `<p>Congratulations! StayLux Admin has reviewed and approved your Hotel Partner application.</p>
               <p>You can now sign in to your dedicated <strong>Hotel Partner Portal</strong> using the same Google, Facebook, or email login you used to apply:</p>
               <p style="margin:18px 0;">
                 <a href="${(0, contact_1.escapeHtml)(loginUrl)}" style="display:inline-block;background:#000000;color:#f7b436;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Sign In to Hotel Partner Portal</a>
               </p>
               <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:10px;padding:14px 16px;margin:16px 0;">
                 <p style="margin:0;font-weight:700;color:#92400e;">Important Next Step: Update Your Payout Bank Details</p>
                 <p style="margin:6px 0 0;font-size:13px;color:#78350f;">Please open the <strong>Profile &amp; Bank Details</strong> tab in your Partner Portal and add your hotel&apos;s payout bank account as soon as possible so StayLux Admin can transfer your scheduled net payouts.</p>
               </div>
               <p style="font-size:13px;color:#4b5563;">Note: New property listings and hotel detail edits go through StayLux Admin verification before going live. Live room availability updates apply immediately without waiting for approval.</p>`
        : `<p>Thank you for applying to StayLux. Unfortunately, we could not approve your partner application at this time.</p>${opts.reason
            ? `<p><strong>Reason:</strong> ${(0, contact_1.escapeHtml)(opts.reason)}</p>`
            : ""}<p>You may update your details and submit a new acceptance form whenever ready.</p>`}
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
async function sendPartnerManualInviteEmail(opts) {
    const transporter = (0, contact_1.getMailTransporter)();
    if (!transporter || !opts.to)
        return false;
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
        <p>Hello <strong>${(0, contact_1.escapeHtml)(opts.contactName)}</strong>,</p>
        <p>StayLux Admin has created your dedicated Hotel Partner account for <strong>${(0, contact_1.escapeHtml)(opts.businessName)}</strong>.</p>
        <div style="background:#f3f4f6;border:1px solid #d1d5db;border-radius:10px;padding:16px;margin:16px 0;">
          <p style="margin:0 0 6px;font-size:13px;"><strong>Login Username / Email:</strong> <code style="font-size:14px;">${(0, contact_1.escapeHtml)(opts.loginIdentifier)}</code></p>
          <p style="margin:0;font-size:13px;"><strong>One-Time Password:</strong> <code style="font-size:15px;font-weight:700;color:#000;">${(0, contact_1.escapeHtml)(opts.oneTimePassword)}</code></p>
        </div>
        <p style="margin:18px 0;">
          <a href="${(0, contact_1.escapeHtml)(loginUrl)}" style="display:inline-block;background:#000000;color:#f7b436;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Sign In to Partner Portal</a>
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
async function ensurePartnerProfileDoc(userId, defaults) {
    let profile = await PartnerProfile_1.default.findOne({ userId });
    if (!profile) {
        const app = await PartnerApplication_1.default.findOne({ userId }).sort({ createdAt: -1 });
        const firstHotel = await Hotel_1.default.findOne({ ownerId: userId }).sort({ createdAt: 1 });
        profile = await PartnerProfile_1.default.create({
            userId,
            businessName: defaults?.businessName || app?.businessName || firstHotel?.name || "",
            contactName: defaults?.contactName || app?.applicantName || "",
            contactEmail: defaults?.contactEmail || app?.contactEmail || firstHotel?.contactEmail || "",
            contactPhone: defaults?.contactPhone || app?.contactPhone || firstHotel?.contactPhone || "",
            whatsappNumber: defaults?.whatsappNumber || app?.whatsappNumber || firstHotel?.whatsappNumber || "",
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
const getMyPartnerStatus = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const role = await (0, authorization_middleware_1.getUserRole)(req);
        const application = await PartnerApplication_1.default.findOne({ userId }).sort({
            createdAt: -1,
        });
        const profile = role === "hotel_partner"
            ? await ensurePartnerProfileDoc(userId)
            : await PartnerProfile_1.default.findOne({ userId });
        res.status(200).json({ role, application, profile });
    }
    catch (error) {
        next(error);
    }
};
exports.getMyPartnerStatus = getMyPartnerStatus;
const getMyPartnerProfile = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const profile = await ensurePartnerProfileDoc(userId);
        res.status(200).json({ profile });
    }
    catch (error) {
        next(error);
    }
};
exports.getMyPartnerProfile = getMyPartnerProfile;
const updateMyPartnerProfile = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const parsed = UpdatePartnerProfileDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const profile = await ensurePartnerProfileDoc(userId);
        const data = parsed.data;
        if (typeof data.businessName === "string")
            profile.businessName = data.businessName;
        if (typeof data.contactName === "string")
            profile.contactName = data.contactName;
        if (typeof data.contactEmail === "string")
            profile.contactEmail = data.contactEmail;
        if (typeof data.contactPhone === "string")
            profile.contactPhone = data.contactPhone;
        if (typeof data.whatsappNumber === "string") {
            profile.whatsappNumber = data.whatsappNumber.replace(/[^0-9+]/g, "");
        }
        if (typeof data.city === "string")
            profile.city = data.city;
        if (typeof data.country === "string")
            profile.country = data.country;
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
                await Hotel_1.default.updateMany({ ownerId: userId }, { $set: { payoutBankDetails: profile.payoutBankDetails } });
            }
        }
        await profile.save();
        res.status(200).json({
            message: "Partner profile & payout bank details saved!",
            profile,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updateMyPartnerProfile = updateMyPartnerProfile;
/**
 * Marks a brand-new OAuth/email partner signup as a pending partner applicant
 * (does NOT auto-approve as hotel_partner; Admin must approve their acceptance form first).
 */
const claimPartnerRole = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        if (!userId) {
            throw new forbidden_error_1.default("Authentication required");
        }
        const user = await express_1.clerkClient.users.getUser(userId);
        const existingRole = user?.publicMetadata?.role;
        if (existingRole === "admin") {
            throw new forbidden_error_1.default("Admin accounts cannot apply as a Hotel Partner.");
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
        if (existingRole === "user" ||
            user?.unsafeMetadata?.intendedRole === "user") {
            throw new forbidden_error_1.default("Traveler accounts cannot be converted into Hotel Partner accounts. Please sign out and sign in or register with a separate business account.");
        }
        const existingBooking = await Booking_1.default.exists({ userId });
        if (existingBooking) {
            throw new forbidden_error_1.default("Accounts with personal travel bookings cannot be converted into Hotel Partner accounts.");
        }
        // Tag as pending partner applicant so SiteConfigSync does not stamp "user"
        if (user?.unsafeMetadata?.intendedRole !== "hotel_partner") {
            await express_1.clerkClient.users.updateUserMetadata(userId, {
                unsafeMetadata: {
                    ...(user.unsafeMetadata || {}),
                    intendedRole: "hotel_partner",
                },
            });
        }
        const application = await PartnerApplication_1.default.findOne({ userId }).sort({
            createdAt: -1,
        });
        res.status(200).json({
            role: "pending_partner",
            status: application?.status || "needs_acceptance_form",
            application,
            message: "Please complete the Hotel Partner Acceptance Form for StayLux Admin review.",
        });
    }
    catch (error) {
        next(error);
    }
};
exports.claimPartnerRole = claimPartnerRole;
const submitPartnerApplication = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        if (!userId) {
            throw new forbidden_error_1.default("Please sign in via Google, Facebook, or Email on the Partner Portal to submit the acceptance form.");
        }
        const user = await express_1.clerkClient.users.getUser(userId);
        const existingRole = user?.publicMetadata?.role;
        if (existingRole === "admin") {
            throw new forbidden_error_1.default("Admin accounts cannot submit partner applications.");
        }
        // Block already-locked normal Traveler accounts from converting into hotel partners
        if (existingRole === "user" ||
            user?.unsafeMetadata?.intendedRole === "user") {
            throw new forbidden_error_1.default("Traveler accounts cannot register as Hotel Partners. Please sign out and register a separate Hotel Partner account.");
        }
        if (existingRole !== "hotel_partner" && existingRole !== "hotel") {
            const existingBooking = await Booking_1.default.exists({ userId });
            if (existingBooking) {
                throw new forbidden_error_1.default("Accounts with guest travel bookings cannot register as Hotel Partners.");
            }
        }
        const existingPending = await PartnerApplication_1.default.findOne({
            userId,
            status: "pending",
        });
        if (existingPending) {
            throw new validation_error_1.default("You already have a Partner Acceptance Form pending StayLux Admin review.");
        }
        const parsed = PartnerApplicationDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        if (parsed.data.acceptedTerms === false) {
            throw new validation_error_1.default("You must accept the StayLux Hotel Partner Terms, Bank-Transfer Mediation, and Refund Policy to continue.");
        }
        const clerkEmail = user?.emailAddresses?.[0]?.emailAddress || "";
        const resolvedApplicantEmail = (parsed.data.applicantEmail || "").trim() ||
            clerkEmail ||
            parsed.data.contactEmail;
        // Ensure unsafeMetadata marks this account as partner applicant while awaiting Admin review
        if (existingRole !== "hotel_partner" &&
            existingRole !== "hotel" &&
            user?.unsafeMetadata?.intendedRole !== "hotel_partner") {
            await express_1.clerkClient.users.updateUserMetadata(userId, {
                unsafeMetadata: {
                    ...(user.unsafeMetadata || {}),
                    intendedRole: "hotel_partner",
                },
            });
        }
        const created = await PartnerApplication_1.default.create({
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
            message: "Partner Acceptance Form submitted! Once StayLux Admin approves your application, you will receive a welcome email to sign in and update your bank details.",
            application: created,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.submitPartnerApplication = submitPartnerApplication;
const createPartnerManuallyAdmin = async (req, res, next) => {
    try {
        const adminUserId = req?.auth?.userId;
        const parsed = AdminManualPartnerDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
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
        const uniqueSuffix = crypto_1.default.randomBytes(2).toString("hex");
        const username = data.username
            ? baseSlug
            : `partner_${baseSlug || "hotel"}_${uniqueSuffix}`;
        const nameParts = data.contactName.split(/\s+/).filter(Boolean);
        const firstName = nameParts[0] || data.businessName.split(" ")[0] || "Hotel";
        const lastName = nameParts.slice(1).join(" ") || "Partner";
        let createdClerkUser = null;
        let loginIdentifier = data.contactEmail;
        // Try creating with emailAddress + username first; fallback to username-only if Clerk Dashboard disables direct email_address creation
        try {
            createdClerkUser = await express_1.clerkClient.users.createUser({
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
        }
        catch (firstErr) {
            const paramErr = Array.isArray(firstErr?.errors)
                ? firstErr.errors.some((e) => e?.meta?.paramName === "email_address" || e?.code === "form_param_unknown")
                : false;
            if (!paramErr) {
                const msg = firstErr?.errors?.[0]?.longMessage ||
                    firstErr?.errors?.[0]?.message ||
                    firstErr?.message ||
                    "Failed to create Clerk partner account";
                throw new validation_error_1.default(msg);
            }
            createdClerkUser = await express_1.clerkClient.users.createUser({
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
        (0, authorization_middleware_1.invalidateRoleCache)(userId);
        const [application, profile] = await Promise.all([
            PartnerApplication_1.default.create({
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
        }
        catch (err) {
            logger_1.default.warn("Manual partner welcome email skipped:", err?.message ?? err);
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
    }
    catch (error) {
        next(error);
    }
};
exports.createPartnerManuallyAdmin = createPartnerManuallyAdmin;
const getAllPartnerApplications = async (_req, res, next) => {
    try {
        const applications = await PartnerApplication_1.default.find().sort({ createdAt: -1 });
        res.status(200).json({ applications });
    }
    catch (error) {
        next(error);
    }
};
exports.getAllPartnerApplications = getAllPartnerApplications;
const getClerkPartnerUsers = async (_req, res, next) => {
    try {
        const resp = await express_1.clerkClient.users.getUserList({ limit: 100 });
        const partners = (resp.data || [])
            .filter((u) => {
            const role = u?.publicMetadata?.role;
            return role === "hotel_partner" || role === "hotel";
        })
            .map((u) => ({
            id: u.id,
            name: [u.firstName, u.lastName].filter(Boolean).join(" ").trim() ||
                u.username ||
                "Hotel Partner",
            username: u.username || "",
            email: u.emailAddresses?.[0]?.emailAddress || "",
            businessName: String(u?.publicMetadata?.partnerBusinessName || ""),
        }));
        res.status(200).json({ partners });
    }
    catch (error) {
        next(error);
    }
};
exports.getClerkPartnerUsers = getClerkPartnerUsers;
const reviewPartnerApplication = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { status, rejectionReason = "" } = req.body;
        const adminUserId = req?.auth?.userId;
        if (!["approved", "rejected"].includes(status)) {
            throw new validation_error_1.default("Status must be 'approved' or 'rejected'");
        }
        const application = await PartnerApplication_1.default.findById(id);
        if (!application) {
            throw new not_found_error_1.default("Partner application not found");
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
                    const user = await express_1.clerkClient.users.getUser(application.userId);
                    const currentRole = user?.publicMetadata?.role;
                    if (currentRole !== "admin") {
                        await express_1.clerkClient.users.updateUserMetadata(application.userId, {
                            publicMetadata: {
                                ...(user.publicMetadata || {}),
                                role: "hotel_partner",
                                partnerBusinessName: application.businessName,
                            },
                        });
                    }
                    (0, authorization_middleware_1.invalidateRoleCache)(application.userId);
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
                }
                catch (err) {
                    logger_1.default.warn("Clerk role update warning:", err?.message ?? err);
                }
            }
            else {
                const inviteEmail = (application.contactEmail || application.applicantEmail || "").trim();
                if (inviteEmail) {
                    try {
                        const loginUrl = getPartnerLoginUrl();
                        await express_1.clerkClient.invitations.createInvitation({
                            emailAddress: inviteEmail,
                            publicMetadata: {
                                role: "hotel_partner",
                                partnerBusinessName: application.businessName,
                            },
                            redirectUrl: loginUrl,
                            ignoreExisting: false,
                        });
                        provisioningNote = `Partner invitation sent to ${inviteEmail}.`;
                    }
                    catch (err) {
                        logger_1.default.warn("Clerk partner invitation skipped:", err?.message ?? err);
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
        }).catch((err) => logger_1.default.warn("Partner status email skipped:", err?.message ?? err));
        res.status(200).json({
            message: provisioningNote
                ? `Partner application ${status}. ${provisioningNote}`
                : `Partner application ${status}`,
            application,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.reviewPartnerApplication = reviewPartnerApplication;
const revokePartnerAccess = async (req, res, next) => {
    try {
        const { id } = req.params;
        const application = await PartnerApplication_1.default.findById(id);
        if (!application) {
            throw new not_found_error_1.default("Partner record not found");
        }
        if (application.userId) {
            try {
                const user = await express_1.clerkClient.users.getUser(application.userId);
                if (user?.publicMetadata?.role !== "admin") {
                    await express_1.clerkClient.users.updateUserMetadata(application.userId, {
                        publicMetadata: {
                            ...(user.publicMetadata || {}),
                            role: "user",
                        },
                    });
                }
                (0, authorization_middleware_1.invalidateRoleCache)(application.userId);
            }
            catch (err) {
                logger_1.default.warn("Clerk role revoke warning:", err?.message ?? err);
            }
            // Suspend the revoked partner's hotels and deactivate hotel-specific offers so no new bookings arrive
            const revokedHotels = await Hotel_1.default.find({ ownerId: application.userId }, { _id: 1 });
            if (revokedHotels.length > 0) {
                const revokedIds = revokedHotels.map((h) => h._id);
                await Promise.all([
                    Hotel_1.default.updateMany({ _id: { $in: revokedIds } }, {
                        $set: {
                            isListed: false,
                            approvalStatus: "suspended",
                            rejectionReason: req.body?.reason || "Partner access revoked by administrator",
                        },
                    }),
                    Offer_1.default.updateMany({ hotelId: { $in: revokedIds } }, { $set: { isActive: false } }),
                    ...revokedIds.map((hid) => (0, embedding_1.removeHotelVector)(String(hid)).catch(() => { })),
                ]);
                (0, hotel_filters_1.invalidateHotelFiltersCache)();
            }
        }
        application.status = "rejected";
        application.rejectionReason =
            req.body?.reason || "Partner access revoked by administrator";
        application.reviewedAt = new Date();
        application.reviewedBy = req?.auth?.userId;
        await application.save();
        res.status(200).json({
            message: "Partner access revoked",
            application,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.revokePartnerAccess = revokePartnerAccess;
const deletePartnerApplicationAdmin = async (req, res, next) => {
    try {
        const { id } = req.params;
        const application = await PartnerApplication_1.default.findById(id);
        if (!application) {
            throw new not_found_error_1.default("Partner application not found");
        }
        if (application.status === "approved") {
            throw new validation_error_1.default("Revoke active partner access first before deleting this application record.");
        }
        await PartnerApplication_1.default.findByIdAndDelete(id);
        res.status(200).json({
            message: `Deleted partner application for ${application.businessName || application.applicantName}`,
            applicationId: String(id),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.deletePartnerApplicationAdmin = deletePartnerApplicationAdmin;
const deleteMyPartnerProfile = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const role = await (0, authorization_middleware_1.getUserRole)(req);
        const mode = req.body?.mode === "delete_account" ? "delete_account" : "close_partner";
        if (role === "admin") {
            throw new forbidden_error_1.default("Admin accounts cannot be deleted here.");
        }
        const myHotels = await Hotel_1.default.find({ ownerId: userId }, { _id: 1, name: 1 });
        const hotelIds = myHotels.map((h) => h._id);
        if (hotelIds.length > 0) {
            await (0, booking_helpers_1.syncBookingLifecycleStatuses)({ hotelId: { $in: hotelIds } });
            const now = new Date();
            const activeStays = await Booking_1.default.countDocuments({
                hotelId: { $in: hotelIds },
                status: { $in: ["Confirmed", "Checked_In", "Ongoing"] },
                departureDate: { $gte: now },
            });
            if (activeStays > 0) {
                throw new validation_error_1.default(`Cannot close partner profile while ${activeStays} confirmed upcoming stay(s) exist at your properties.`);
            }
            const unsettledPayouts = await Booking_1.default.countDocuments({
                hotelId: { $in: hotelIds },
                payoutStatus: { $in: ["Escrow_Held", "Payable", "Overdue"] },
            });
            if (unsettledPayouts > 0) {
                throw new validation_error_1.default(`Cannot close partner profile while ${unsettledPayouts} booking payout(s) are still pending settlement from StayLux Admin.`);
            }
        }
        if (mode === "delete_account") {
            await (0, account_1.assertGuestAccountDeletable)(userId);
        }
        if (hotelIds.length > 0) {
            await Promise.all([
                Booking_1.default.updateMany({
                    hotelId: { $in: hotelIds },
                    status: { $in: ["Pending_Payment", "Pending_Confirmation"] },
                }, {
                    $set: {
                        status: "Canceled",
                        paymentStatus: "Expired",
                        payoutStatus: "Voided",
                        commissionStatus: "Waived",
                        canceledBy: "hotel",
                        cancellationReason: "Hotel partner closed account",
                    },
                }),
                Hotel_1.default.updateMany({ _id: { $in: hotelIds } }, {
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
                }),
                Offer_1.default.updateMany({ hotelId: { $in: hotelIds } }, { $set: { isActive: false } }),
                ...hotelIds.map((hid) => (0, embedding_1.removeHotelVector)(String(hid)).catch(() => { })),
            ]);
            (0, hotel_filters_1.invalidateHotelFiltersCache)();
        }
        await Promise.all([
            PartnerApplication_1.default.updateMany({ userId }, {
                $set: {
                    status: "rejected",
                    rejectionReason: "Closed by hotel partner",
                    reviewedAt: new Date(),
                },
            }),
            PartnerProfile_1.default.deleteOne({ userId }),
        ]);
        if (mode === "delete_account") {
            await (0, account_1.anonymizeGuestData)(userId);
            try {
                await express_1.clerkClient.users.deleteUser(userId);
            }
            catch (err) {
                logger_1.default.warn("Clerk partner account delete warning:", err?.message ?? err);
            }
            (0, authorization_middleware_1.invalidateRoleCache)(userId);
            res.status(200).json({
                message: "Your hotel listings have been closed and your entire StayLux account has been permanently deleted.",
                deletedAccount: true,
            });
            return;
        }
        try {
            const user = await express_1.clerkClient.users.getUser(userId);
            if (user?.publicMetadata?.role !== "admin") {
                await express_1.clerkClient.users.updateUserMetadata(userId, {
                    publicMetadata: {
                        ...(user.publicMetadata || {}),
                        role: "user",
                    },
                });
            }
            (0, authorization_middleware_1.invalidateRoleCache)(userId);
        }
        catch (err) {
            logger_1.default.warn("Clerk partner close downgrade warning:", err?.message ?? err);
        }
        res.status(200).json({
            message: "Your Hotel Partner profile has been closed and all property listings are now unlisted.",
            deletedAccount: false,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.deleteMyPartnerProfile = deleteMyPartnerProfile;
