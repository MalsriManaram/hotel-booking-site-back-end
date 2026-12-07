import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import SiteContent, {
  DEFAULT_SITE_CONTENT,
} from "../infrastructure/schemas/SiteContent";
import ValidationError from "../domain/errors/validation-error";

const SAFE_HTTP_URL_RE = /^https?:\/\//i;
const SAFE_IMAGE_URL_RE = /^(?:https?:\/\/|\/assets\/|data:image\/(?:png|jpe?g|webp|gif|avif);base64,)/i;

const OptionalSafeHttpUrl = z
  .string()
  .trim()
  .max(300)
  .refine(
    (val) => val === "" || SAFE_HTTP_URL_RE.test(val),
    "URL must start with https:// or http://"
  )
  .optional();

const OptionalSafeImageUrl = z
  .string()
  .trim()
  .refine(
    (val) => val === "" || SAFE_IMAGE_URL_RE.test(val),
    "Image must be an https://, http://, /assets/, or data:image URL"
  )
  .optional();

const CardItemDTO = z.object({
  title: z.string().trim().min(1, "Card title is required").max(120),
  description: z.string().trim().min(1, "Card description is required").max(500),
});

const AboutContentDTO = z.object({
  eyebrow: z.string().trim().max(120).optional(),
  headline: z.string().trim().min(1).max(160).optional(),
  subtitle: z.string().trim().max(500).optional(),
  heroImage: OptionalSafeImageUrl,
  heroBannerTitle: z.string().trim().max(200).optional(),
  missionTitle: z.string().trim().max(120).optional(),
  missionText: z.string().trim().max(2000).optional(),
  valuesHeading: z.string().trim().max(160).optional(),
  values: z.array(CardItemDTO).min(1).max(6).optional(),
  teamHeading: z.string().trim().max(120).optional(),
  teamImage: OptionalSafeImageUrl,
  teamDescription: z.string().trim().max(2000).optional(),
  globalReachHeading: z.string().trim().max(160).optional(),
  highlights: z.array(CardItemDTO).min(1).max(6).optional(),
});

const ContactContentDTO = z.object({
  eyebrow: z.string().trim().max(120).optional(),
  headline: z.string().trim().min(1).max(160).optional(),
  subtitle: z.string().trim().max(500).optional(),
  supportTitle: z.string().trim().max(160).optional(),
  supportSubtitle: z.string().trim().max(240).optional(),
  email: z.string().trim().email("Valid contact email is required").optional(),
  phone: z.string().trim().min(5).max(40).optional(),
  whatsappNumber: z.string().trim().min(5).max(40).optional(),
  address: z.string().trim().max(240).optional(),
  mapLocation: z.string().trim().max(200).optional(),
  mapTitle: z.string().trim().max(160).optional(),
  responseTimeNote: z.string().trim().max(200).optional(),
  calloutTitle: z.string().trim().max(160).optional(),
  calloutDescription: z.string().trim().max(600).optional(),
  socials: z
    .object({
      facebook: OptionalSafeHttpUrl,
      twitter: OptionalSafeHttpUrl,
      instagram: OptionalSafeHttpUrl,
      linkedin: OptionalSafeHttpUrl,
    })
    .optional(),
});

const CuratedPackageDTO = z.object({
  title: z.string().trim().min(1).max(160),
  tag: z.string().trim().max(80).optional().default(""),
  perks: z.array(z.string().trim().min(1).max(300)).min(1).max(8),
  ctaLink: z.string().trim().max(300).optional().default("/hotels"),
});

const LoyaltyTierDTO = z.object({
  name: z.string().trim().min(1).max(80),
  minPoints: z.coerce.number().min(0),
  maxPoints: z.coerce.number().min(0).nullable().optional().default(null),
  pointsLabel: z.string().trim().max(80).optional().default(""),
  highlight: z.string().trim().max(300).optional().default(""),
  badgeClass: z.string().trim().max(120).optional().default("bg-emerald-600 text-white"),
});

const ExchangeRateDTO = z.object({
  code: z.string().trim().min(2).max(8).toUpperCase(),
  symbol: z.string().trim().min(1).max(12),
  rate: z.coerce.number().positive(),
  label: z.string().trim().min(1).max(40),
});

const UpdateSiteContentDTO = z.object({
  about: AboutContentDTO.optional(),
  contact: ContactContentDTO.optional(),
  curatedPackages: z.array(CuratedPackageDTO).max(12).optional(),
  loyalty: z
    .object({
      pointsPerUsd: z.coerce.number().min(1).max(1000).optional(),
      tiers: z.array(LoyaltyTierDTO).min(1).max(8).optional(),
    })
    .optional(),
  exchangeRates: z.array(ExchangeRateDTO).min(1).max(20).optional(),
});

function pickText(val: unknown, fallback: string): string {
  return typeof val === "string" && val.trim().length > 0 ? val : fallback;
}

function mergeWithDefaults(doc: any) {
  const raw = doc ? (typeof doc.toObject === "function" ? doc.toObject() : doc) : {};
  const rawAbout = raw.about || {};
  const rawContact = raw.contact || {};
  const defAbout = DEFAULT_SITE_CONTENT.about;
  const defContact = DEFAULT_SITE_CONTENT.contact;

  return {
    about: {
      eyebrow: pickText(rawAbout.eyebrow, defAbout.eyebrow),
      headline: pickText(rawAbout.headline, defAbout.headline),
      subtitle: pickText(rawAbout.subtitle, defAbout.subtitle),
      heroImage: pickText(rawAbout.heroImage, defAbout.heroImage),
      heroBannerTitle: pickText(rawAbout.heroBannerTitle, defAbout.heroBannerTitle),
      missionTitle: pickText(rawAbout.missionTitle, defAbout.missionTitle),
      missionText: pickText(rawAbout.missionText, defAbout.missionText),
      valuesHeading: pickText(rawAbout.valuesHeading, defAbout.valuesHeading),
      values:
        Array.isArray(rawAbout.values) && rawAbout.values.length > 0
          ? rawAbout.values
          : defAbout.values,
      teamHeading: pickText(rawAbout.teamHeading, defAbout.teamHeading),
      teamImage: pickText(rawAbout.teamImage, defAbout.teamImage),
      teamDescription: pickText(rawAbout.teamDescription, defAbout.teamDescription),
      globalReachHeading: pickText(
        rawAbout.globalReachHeading,
        defAbout.globalReachHeading
      ),
      highlights:
        Array.isArray(rawAbout.highlights) && rawAbout.highlights.length > 0
          ? rawAbout.highlights
          : defAbout.highlights,
    },
    contact: {
      eyebrow: pickText(rawContact.eyebrow, defContact.eyebrow),
      headline: pickText(rawContact.headline, defContact.headline),
      subtitle: pickText(rawContact.subtitle, defContact.subtitle),
      supportTitle: pickText(rawContact.supportTitle, defContact.supportTitle),
      supportSubtitle: pickText(
        rawContact.supportSubtitle,
        defContact.supportSubtitle
      ),
      email: pickText(rawContact.email, defContact.email),
      phone: pickText(rawContact.phone, defContact.phone),
      whatsappNumber: pickText(
        rawContact.whatsappNumber,
        defContact.whatsappNumber
      ),
      address: pickText(rawContact.address, defContact.address),
      mapLocation: pickText(rawContact.mapLocation, defContact.mapLocation),
      mapTitle: pickText(rawContact.mapTitle, defContact.mapTitle),
      responseTimeNote: pickText(
        rawContact.responseTimeNote,
        defContact.responseTimeNote
      ),
      calloutTitle: pickText(rawContact.calloutTitle, defContact.calloutTitle),
      calloutDescription: pickText(
        rawContact.calloutDescription,
        defContact.calloutDescription
      ),
      socials: {
        ...defContact.socials,
        ...(rawContact.socials || {}),
      },
    },
    curatedPackages:
      Array.isArray(raw.curatedPackages) && raw.curatedPackages.length > 0
        ? raw.curatedPackages
        : DEFAULT_SITE_CONTENT.curatedPackages,
    loyalty: {
      pointsPerUsd:
        Number(raw.loyalty?.pointsPerUsd) ||
        DEFAULT_SITE_CONTENT.loyalty.pointsPerUsd,
      tiers:
        Array.isArray(raw.loyalty?.tiers) && raw.loyalty.tiers.length > 0
          ? raw.loyalty.tiers
          : DEFAULT_SITE_CONTENT.loyalty.tiers,
    },
    exchangeRates:
      Array.isArray(raw.exchangeRates) && raw.exchangeRates.length > 0
        ? raw.exchangeRates
        : DEFAULT_SITE_CONTENT.exchangeRates,
    updatedAt: raw.updatedAt || null,
  };
}

export async function ensureDefaultSiteContent() {
  let doc: any = await SiteContent.findOne({ key: "main" });
  if (!doc) {
    doc = await SiteContent.create({
      key: "main",
      about: DEFAULT_SITE_CONTENT.about,
      contact: DEFAULT_SITE_CONTENT.contact,
      curatedPackages: DEFAULT_SITE_CONTENT.curatedPackages,
      loyalty: DEFAULT_SITE_CONTENT.loyalty,
      exchangeRates: DEFAULT_SITE_CONTENT.exchangeRates,
    });
    return doc;
  }

  let dirty = false;
  if (!doc.about?.headline || !doc.about?.missionText) {
    doc.about = { ...DEFAULT_SITE_CONTENT.about, ...(doc.about?.toObject?.() || doc.about || {}) };
    dirty = true;
  }
  if (!doc.contact?.email) {
    doc.contact = { ...DEFAULT_SITE_CONTENT.contact, ...(doc.contact?.toObject?.() || doc.contact || {}) };
    dirty = true;
  }
  if (!doc.contact?.phone) {
    doc.contact.phone = DEFAULT_SITE_CONTENT.contact.phone;
    dirty = true;
  }
  if (!doc.contact?.whatsappNumber) {
    doc.contact.whatsappNumber = DEFAULT_SITE_CONTENT.contact.whatsappNumber;
    dirty = true;
  }
  if (!Array.isArray(doc.curatedPackages) || doc.curatedPackages.length === 0) {
    doc.curatedPackages = DEFAULT_SITE_CONTENT.curatedPackages;
    dirty = true;
  }
  if (!doc.loyalty?.tiers?.length) {
    doc.loyalty = DEFAULT_SITE_CONTENT.loyalty;
    dirty = true;
  }
  if (!Array.isArray(doc.exchangeRates) || doc.exchangeRates.length === 0) {
    doc.exchangeRates = DEFAULT_SITE_CONTENT.exchangeRates;
    dirty = true;
  }
  if (dirty) {
    await doc.save();
  }
  return doc;
}

export const getSiteContent = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const doc = await ensureDefaultSiteContent();
    res.status(200).json(mergeWithDefaults(doc));
  } catch (error) {
    next(error);
  }
};

export const updateSiteContent = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const parsed = UpdateSiteContentDTO.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", ")
      );
    }

    let doc: any = await SiteContent.findOne({ key: "main" });
    if (!doc) {
      doc = await SiteContent.create({
        key: "main",
        about: DEFAULT_SITE_CONTENT.about,
        contact: DEFAULT_SITE_CONTENT.contact,
      });
    }

    const current = mergeWithDefaults(doc);

    if (parsed.data.about) {
      doc.about = {
        ...current.about,
        ...parsed.data.about,
      };
    }

    if (parsed.data.contact) {
      doc.contact = {
        ...current.contact,
        ...parsed.data.contact,
        socials: {
          ...current.contact.socials,
          ...(parsed.data.contact.socials || {}),
        },
      };
    }

    if (parsed.data.curatedPackages) {
      doc.curatedPackages = parsed.data.curatedPackages;
    }

    if (parsed.data.loyalty) {
      doc.loyalty = {
        pointsPerUsd:
          parsed.data.loyalty.pointsPerUsd ?? current.loyalty.pointsPerUsd,
        tiers: parsed.data.loyalty.tiers ?? current.loyalty.tiers,
      };
    }

    if (parsed.data.exchangeRates) {
      doc.exchangeRates = parsed.data.exchangeRates;
    }

    doc.updatedBy = (req as any)?.auth?.userId || null;
    await doc.save();

    res.status(200).json({
      message: "Site page content updated",
      ...mergeWithDefaults(doc),
    });
  } catch (error) {
    next(error);
  }
};

export const resetSiteContent = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const updated = await SiteContent.findOneAndUpdate(
      { key: "main" },
      {
        $set: {
          about: DEFAULT_SITE_CONTENT.about,
          contact: DEFAULT_SITE_CONTENT.contact,
          updatedBy: (req as any)?.auth?.userId || null,
        },
      },
      { upsert: true, new: true }
    );

    res.status(200).json({
      message: "About Us and Contact Us reset to default content",
      ...mergeWithDefaults(updated),
    });
  } catch (error) {
    next(error);
  }
};
