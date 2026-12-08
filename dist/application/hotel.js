"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getAdminDashboardStats = exports.updateHotelApproval = exports.reviewHotelRoomChangesAdmin = exports.updateHotel = exports.deleteHotel = exports.createHotel = exports.getHotelAvailability = exports.getHotelById = exports.getHotelLocations = exports.getAdminAllHotels = exports.getAllHotels = void 0;
const Hotel_1 = __importStar(require("./../infrastructure/schemas/Hotel"));
const seed_hotels_1 = require("../infrastructure/seed-hotels");
const logger_1 = __importDefault(require("../infrastructure/logger"));
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const Contact_1 = __importDefault(require("../infrastructure/schemas/Contact"));
const PartnerApplication_1 = __importDefault(require("../infrastructure/schemas/PartnerApplication"));
const PartnerProfile_1 = __importDefault(require("../infrastructure/schemas/PartnerProfile"));
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const hotel_1 = require("../domain/dtos/hotel");
const embedding_1 = require("./embedding");
const hotel_filters_1 = require("./hotel-filters");
const booking_helpers_1 = require("./booking-helpers");
const authorization_middleware_1 = require("../api/middlewares/authorization-middleware");
const availability_1 = require("./availability");
const getAllHotels = async (req, res, next) => {
    try {
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const limitParam = Number(req.query.limit);
        const pageParam = Number(req.query.page);
        const query = Hotel_1.default.find(Hotel_1.PUBLIC_HOTEL_FILTER).sort({ createdAt: -1 }).lean();
        if (Number.isFinite(limitParam) && limitParam > 0) {
            const safeLimit = Math.min(100, Math.floor(limitParam));
            const safePage = Number.isFinite(pageParam) && pageParam > 0 ? Math.floor(pageParam) : 1;
            query.skip((safePage - 1) * safeLimit).limit(safeLimit);
        }
        const hotels = await query;
        res.status(200).json(hotels.map(Hotel_1.normalizeHotelDoc));
    }
    catch (error) {
        next(error);
    }
};
exports.getAllHotels = getAllHotels;
const getAdminAllHotels = async (_req, res, next) => {
    try {
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const hotels = await Hotel_1.default.find().sort({ createdAt: -1 });
        res
            .status(200)
            .json(hotels.map((h) => (0, Hotel_1.normalizeHotelDoc)(h, { includePrivateContact: true })));
    }
    catch (error) {
        next(error);
    }
};
exports.getAdminAllHotels = getAdminAllHotels;
const getHotelLocations = async (_req, res, next) => {
    try {
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const hotels = await Hotel_1.default.find(Hotel_1.PUBLIC_HOTEL_FILTER, { location: 1 });
        const countries = new Set();
        hotels.forEach((h) => {
            if (!h.location)
                return;
            const parts = h.location.split(",").map((p) => p.trim());
            const countryOrCity = parts[parts.length - 1] || h.location.trim();
            if (countryOrCity)
                countries.add(countryOrCity);
        });
        res.status(200).json({ locations: ["ALL", ...Array.from(countries)] });
    }
    catch (error) {
        next(error);
    }
};
exports.getHotelLocations = getHotelLocations;
const getHotelById = async (req, res, next) => {
    try {
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const hotelId = req.params.id;
        const hotel = await Hotel_1.default.findById(hotelId);
        if (!hotel) {
            throw new not_found_error_1.default("Hotel not found");
        }
        const isPubliclyVisible = (!hotel.approvalStatus || hotel.approvalStatus === "approved") &&
            hotel.isListed !== false;
        const userId = req?.auth?.userId;
        const isOwner = Boolean(userId && hotel.ownerId && hotel.ownerId === userId);
        const isAdminReq = userId ? await (0, authorization_middleware_1.checkIsAdminRequest)(req) : false;
        if (!isPubliclyVisible && !isOwner && !isAdminReq) {
            throw new not_found_error_1.default("Hotel not found");
        }
        res
            .status(200)
            .json((0, Hotel_1.normalizeHotelDoc)(hotel, {
            includePrivateContact: isOwner || isAdminReq,
        }));
    }
    catch (error) {
        next(error);
    }
};
exports.getHotelById = getHotelById;
const getHotelAvailability = async (req, res, next) => {
    try {
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const hotelId = req.params.id;
        const hotelDoc = await Hotel_1.default.findById(hotelId);
        if (!hotelDoc) {
            throw new not_found_error_1.default("Hotel not found");
        }
        const hotel = (0, Hotel_1.normalizeHotelDoc)(hotelDoc);
        const roomTypes = Array.isArray(hotel.roomTypes) ? hotel.roomTypes : [];
        const today = (0, availability_1.startOfDay)(new Date());
        const horizonEnd = new Date(today);
        horizonEnd.setDate(horizonEnd.getDate() + 180);
        const checkInParam = req.query.checkIn ? (0, availability_1.startOfDay)(String(req.query.checkIn)) : null;
        const checkOutParam = req.query.checkOut ? (0, availability_1.startOfDay)(String(req.query.checkOut)) : null;
        const queryStart = checkInParam && !isNaN(checkInParam.getTime()) && checkInParam < today
            ? checkInParam
            : today;
        const queryEnd = checkOutParam && !isNaN(checkOutParam.getTime()) && checkOutParam > horizonEnd
            ? checkOutParam
            : horizonEnd;
        const { bookedByDate, blockedByDate } = await (0, availability_1.computeNightlyOccupancyMap)(hotelId, roomTypes, queryStart, queryEnd);
        const unavailableDatesByRoomType = {};
        const remainingByDateAndRoomKey = {};
        for (const rt of roomTypes) {
            unavailableDatesByRoomType[rt.roomKey || rt.type] = [];
        }
        const allDates = new Set([
            ...Object.keys(bookedByDate),
            ...Object.keys(blockedByDate),
        ]);
        const fullyBookedDates = [];
        for (const dateKey of allDates) {
            let allTypesFull = true;
            remainingByDateAndRoomKey[dateKey] = {};
            for (const rt of roomTypes) {
                const key = rt.roomKey || rt.type;
                const total = Math.max(0, Number(rt.totalRooms) || 0);
                const booked = bookedByDate[dateKey]?.[key] || 0;
                const blocked = blockedByDate[dateKey]?.[key] || 0;
                const remaining = rt.isActive === false ? 0 : Math.max(0, total - booked - blocked);
                remainingByDateAndRoomKey[dateKey][key] = remaining;
                if (remaining <= 0) {
                    unavailableDatesByRoomType[key].push(dateKey);
                }
                else {
                    allTypesFull = false;
                }
            }
            if (allTypesFull) {
                fullyBookedDates.push(dateKey);
            }
        }
        const availableForRangeByRoomKey = {};
        if (checkInParam &&
            checkOutParam &&
            !isNaN(checkInParam.getTime()) &&
            !isNaN(checkOutParam.getTime()) &&
            checkOutParam > checkInParam) {
            for (const rt of roomTypes) {
                const key = rt.roomKey || rt.type;
                if (rt.isActive === false) {
                    availableForRangeByRoomKey[key] = 0;
                    continue;
                }
                const total = Math.max(0, Number(rt.totalRooms) || 0);
                let minRemaining = total;
                const cursor = new Date(checkInParam);
                while (cursor < checkOutParam) {
                    const dk = (0, availability_1.toDateKey)(cursor);
                    const booked = bookedByDate[dk]?.[key] || 0;
                    const blocked = blockedByDate[dk]?.[key] || 0;
                    const remaining = Math.max(0, total - booked - blocked);
                    if (remaining < minRemaining)
                        minRemaining = remaining;
                    cursor.setDate(cursor.getDate() + 1);
                }
                availableForRangeByRoomKey[key] = minRemaining;
            }
        }
        else {
            for (const rt of roomTypes) {
                const key = rt.roomKey || rt.type;
                availableForRangeByRoomKey[key] =
                    rt.isActive === false ? 0 : Math.max(0, Number(rt.totalRooms) || 0);
            }
        }
        res.status(200).json({
            hotelId,
            roomTypes,
            unavailableDatesByRoomType,
            remainingByDateAndRoomKey,
            availableForRangeByRoomKey,
            fullyBookedDates,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getHotelAvailability = getHotelAvailability;
const createHotel = async (req, res, next) => {
    try {
        const parsed = hotel_1.CreateHotelDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const data = parsed.data;
        const roomMode = data.roomOrganizationMode === "rooms_only" ? "rooms_only" : "categories";
        const roomTypes = (0, Hotel_1.normalizeRoomTypes)(data.roomTypes && data.roomTypes.length > 0
            ? data.roomTypes
            : (0, Hotel_1.buildDefaultRoomTypes)(data.price || 100), data.price || 100, roomMode);
        const derivedBasePrice = roomTypes.length > 0
            ? Math.min(...roomTypes.map((r) => Number(r.price) || 0).filter((p) => p > 0))
            : Number(data.price) || 100;
        const images = data.images && data.images.length > 0
            ? Array.from(new Set([data.image, ...data.images]))
            : [data.image];
        const tags = Array.isArray(data.tags)
            ? data.tags.map((t) => t.trim()).filter(Boolean)
            : [];
        const created = await Hotel_1.default.create({
            name: data.name,
            location: data.location,
            image: data.image,
            images,
            price: derivedBasePrice,
            description: data.description,
            amenities: Array.isArray(data.amenities) ? data.amenities : [],
            roomOrganizationMode: roomMode,
            roomTypes,
            policies: data.policies,
            coordinates: data.coordinates ?? undefined,
            tags,
            whatsappNumber: (data.whatsappNumber || "").replace(/[^0-9+]/g, ""),
            contactEmail: data.contactEmail || "",
            contactPhone: data.contactPhone || "",
            payoutBankDetails: data.payoutBankDetails,
            isListed: data.isListed ?? true,
            commissionRate: data.commissionRate ?? null,
            approvalStatus: "approved",
        });
        (0, hotel_filters_1.invalidateHotelFiltersCache)();
        (0, embedding_1.upsertHotelVector)(created).catch((err) => logger_1.default.warn("Vector sync warning on createHotel:", err?.message ?? err));
        res
            .status(201)
            .json((0, Hotel_1.normalizeHotelDoc)(created, { includePrivateContact: true }));
    }
    catch (error) {
        next(error);
    }
};
exports.createHotel = createHotel;
const deleteHotel = async (req, res, next) => {
    try {
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const hotelId = req.params.id;
        const deleted = await Hotel_1.default.findByIdAndDelete(hotelId);
        if (!deleted) {
            throw new not_found_error_1.default("Hotel not found");
        }
        (0, hotel_filters_1.invalidateHotelFiltersCache)();
        (0, embedding_1.removeHotelVector)(hotelId).catch((err) => logger_1.default.warn("Vector cleanup warning on deleteHotel:", err?.message ?? err));
        res.status(200).json({ message: "Hotel deleted successfully" });
    }
    catch (error) {
        next(error);
    }
};
exports.deleteHotel = deleteHotel;
const updateHotel = async (req, res, next) => {
    try {
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const hotelId = req.params.id;
        const parsed = hotel_1.UpdateHotelDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const existing = await Hotel_1.default.findById(hotelId);
        if (!existing) {
            throw new not_found_error_1.default("Hotel not found");
        }
        const updatePayload = { ...parsed.data };
        delete updatePayload.ownerId;
        const nextMode = updatePayload.roomOrganizationMode === "rooms_only" ||
            (updatePayload.roomOrganizationMode === undefined &&
                existing.roomOrganizationMode === "rooms_only")
            ? "rooms_only"
            : "categories";
        if (updatePayload.roomTypes && updatePayload.roomTypes.length > 0) {
            updatePayload.roomTypes = (0, Hotel_1.normalizeRoomTypes)(updatePayload.roomTypes, existing.price || 100, nextMode);
            const minRoomPrice = Math.min(...updatePayload.roomTypes
                .map((r) => Number(r.price) || 0)
                .filter((p) => p > 0));
            if (minRoomPrice > 0) {
                updatePayload.price = minRoomPrice;
            }
        }
        if (updatePayload.image && updatePayload.images) {
            updatePayload.images = Array.from(new Set([updatePayload.image, ...updatePayload.images]));
        }
        if (typeof updatePayload.whatsappNumber === "string") {
            updatePayload.whatsappNumber = updatePayload.whatsappNumber.replace(/[^0-9+]/g, "");
        }
        const updated = await Hotel_1.default.findByIdAndUpdate(hotelId, updatePayload, {
            new: true,
        });
        if (updated) {
            (0, hotel_filters_1.invalidateHotelFiltersCache)();
            (0, embedding_1.upsertHotelVector)(updated).catch((err) => logger_1.default.warn("Vector sync warning on updateHotel:", err?.message ?? err));
        }
        res
            .status(200)
            .json((0, Hotel_1.normalizeHotelDoc)(updated, { includePrivateContact: true }));
    }
    catch (error) {
        next(error);
    }
};
exports.updateHotel = updateHotel;
const reviewHotelRoomChangesAdmin = async (req, res, next) => {
    try {
        const hotelId = req.params.id;
        const adminId = req?.auth?.userId || null;
        const decision = String(req.body?.decision || "").trim().toLowerCase();
        const rejectionReason = String(req.body?.rejectionReason || "")
            .trim()
            .slice(0, 400);
        if (!["approve", "reject"].includes(decision)) {
            throw new validation_error_1.default('decision must be "approve" or "reject"');
        }
        const hotel = await Hotel_1.default.findById(hotelId);
        if (!hotel) {
            throw new not_found_error_1.default("Hotel not found");
        }
        const pending = hotel.pendingRoomChanges;
        if (!pending ||
            pending.status !== "pending" ||
            !Array.isArray(pending.roomTypes) ||
            pending.roomTypes.length === 0) {
            throw new validation_error_1.default("There are no pending room or category changes to review for this property.");
        }
        let partnerEmail = hotel.contactEmail || "";
        if (!partnerEmail && hotel.ownerId) {
            const profile = await PartnerProfile_1.default.findOne({
                userId: hotel.ownerId,
            })
                .select("contactEmail")
                .lean();
            partnerEmail = profile?.contactEmail || "";
        }
        const proposedMode = pending.roomOrganizationMode === "rooms_only"
            ? "rooms_only"
            : "categories";
        if (decision === "approve") {
            const normalized = (0, Hotel_1.normalizeRoomTypes)(pending.roomTypes, hotel.price || 100, proposedMode);
            const activePrices = normalized
                .filter((r) => r.isActive && r.price > 0)
                .map((r) => r.price);
            const allPrices = normalized
                .map((r) => r.price)
                .filter((p) => p > 0);
            const minPrice = activePrices.length > 0
                ? Math.min(...activePrices)
                : allPrices.length > 0
                    ? Math.min(...allPrices)
                    : hotel.price;
            hotel.roomOrganizationMode = proposedMode;
            hotel.roomTypes = normalized;
            hotel.price = minPrice;
            hotel.pendingRoomChanges = {
                status: "none",
                roomOrganizationMode: proposedMode,
                roomTypes: [],
                note: "",
                rejectionReason: "",
                submittedAt: null,
                submittedBy: null,
                reviewedAt: new Date(),
                reviewedBy: adminId,
            };
            await hotel.save();
            (0, hotel_filters_1.invalidateHotelFiltersCache)();
            if (hotel.approvalStatus === "approved") {
                (0, embedding_1.upsertHotelVector)(hotel).catch(() => { });
            }
            if (partnerEmail) {
                (0, booking_helpers_1.sendBookingEmail)({
                    to: partnerEmail,
                    subject: `Approved: Room & Category Changes Live — ${hotel.name}`,
                    heading: "Your Room & Category Changes Have Been Approved!",
                    bookingRef: `ROOMS-${String(hotel._id).slice(-6).toUpperCase()}`,
                    hotelName: hotel.name,
                    roomName: proposedMode === "rooms_only"
                        ? `Rooms Only (${normalized.length} named rooms)`
                        : `Categorized Rooms (${normalized.length} categories)`,
                    roomsCount: normalized.reduce((sum, r) => sum + (Number(r.totalRooms) || 0), 0),
                    arrivalDate: new Date(),
                    departureDate: new Date(),
                    totalPrice: minPrice,
                    priceLabel: "Updated Starting Rate",
                    statusLabel: "Approved & Published Live",
                    extraNote: "StayLux Admin has approved your room/category edits. Your updated rooms and rates are now live for guest bookings.",
                }).catch(() => { });
            }
            res.status(200).json({
                message: `Approved and published new room setup for ${hotel.name}!`,
                hotel: (0, Hotel_1.normalizeHotelDoc)(hotel, { includePrivateContact: true }),
            });
            return;
        }
        hotel.pendingRoomChanges.status = "rejected";
        hotel.pendingRoomChanges.rejectionReason =
            rejectionReason ||
                "Requested room/category changes need revision. Please review and resubmit.";
        hotel.pendingRoomChanges.reviewedAt = new Date();
        hotel.pendingRoomChanges.reviewedBy = adminId;
        await hotel.save();
        if (partnerEmail) {
            (0, booking_helpers_1.sendBookingEmail)({
                to: partnerEmail,
                subject: `Revision Requested: Room & Category Changes — ${hotel.name}`,
                heading: "Room & Category Update Requires Revision",
                bookingRef: `ROOMS-${String(hotel._id).slice(-6).toUpperCase()}`,
                hotelName: hotel.name,
                roomName: proposedMode === "rooms_only" ? "Rooms Only Setup" : "Room Categories",
                roomsCount: pending.roomTypes.length,
                arrivalDate: new Date(),
                departureDate: new Date(),
                totalPrice: hotel.price || 0,
                priceLabel: "Current Starting Rate",
                statusLabel: "Changes Requested by Admin",
                extraNote: `Admin Note: ${hotel.pendingRoomChanges.rejectionReason} — Your existing live rooms remain active. Open My Properties or Room Availability to revise and resubmit.`,
            }).catch(() => { });
        }
        res.status(200).json({
            message: `Room changes rejected for ${hotel.name} and partner notified.`,
            hotel: (0, Hotel_1.normalizeHotelDoc)(hotel, { includePrivateContact: true }),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.reviewHotelRoomChangesAdmin = reviewHotelRoomChangesAdmin;
const updateHotelApproval = async (req, res, next) => {
    try {
        await (0, seed_hotels_1.ensureExistingHotelsPartnerReady)();
        const hotelId = req.params.id;
        const { approvalStatus, rejectionReason = "" } = req.body;
        if (!["pending", "approved", "rejected", "suspended"].includes(approvalStatus)) {
            throw new validation_error_1.default("approvalStatus must be pending, approved, rejected, or suspended");
        }
        const hotel = await Hotel_1.default.findById(hotelId);
        if (!hotel) {
            throw new not_found_error_1.default("Hotel not found");
        }
        hotel.approvalStatus = approvalStatus;
        hotel.rejectionReason =
            approvalStatus === "rejected" || approvalStatus === "suspended"
                ? String(rejectionReason || "")
                : "";
        await hotel.save();
        (0, hotel_filters_1.invalidateHotelFiltersCache)();
        if (approvalStatus === "approved") {
            (0, embedding_1.upsertHotelVector)(hotel).catch((err) => logger_1.default.warn("Vector sync warning on approveHotel:", err?.message ?? err));
        }
        else {
            (0, embedding_1.removeHotelVector)(hotelId).catch((err) => logger_1.default.warn("Vector cleanup warning on unapproveHotel:", err?.message ?? err));
        }
        res.status(200).json({
            message: `Hotel status updated to ${approvalStatus}`,
            hotel: (0, Hotel_1.normalizeHotelDoc)(hotel, { includePrivateContact: true }),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updateHotelApproval = updateHotelApproval;
const getAdminDashboardStats = async (_req, res, next) => {
    try {
        const [hotelsCount, pendingHotelsCount, pendingPartnerAppsCount, bookings, unreadContactsCount,] = await Promise.all([
            Hotel_1.default.countDocuments(),
            Hotel_1.default.countDocuments({ approvalStatus: "pending" }),
            PartnerApplication_1.default.countDocuments({ status: "pending" }),
            Booking_1.default.find().populate({ path: "hotelId", model: "Hotel" }),
            Contact_1.default.countDocuments({ status: { $ne: "resolved" } }),
        ]);
        if (bookings.length > 0) {
            await (0, booking_helpers_1.syncBookingLifecycleStatuses)(bookings);
        }
        const now = new Date();
        let totalRevenue = 0;
        let ongoingCount = 0;
        let completedCount = 0;
        let canceledCount = 0;
        let pendingBankVerifyCount = 0;
        let proofSubmittedCount = 0;
        let pendingRefundCount = 0;
        let overduePayoutCount = 0;
        for (const b of bookings) {
            const amount = Number(b.finalAmount ?? b.payment) || 0;
            const netAmt = Number(b.hotelNetAmount) || 0;
            if (b.refundStatus === "Refund_Pending" && amount > 0) {
                pendingRefundCount += 1;
            }
            if (b.payoutStatus === "Overdue" &&
                netAmt > 0 &&
                amount > 0 &&
                !["Canceled", "No_Show", "Expired"].includes(b.status)) {
                overduePayoutCount += 1;
            }
            if (b.status === "Canceled" ||
                b.status === "No_Show" ||
                b.status === "Expired") {
                canceledCount += 1;
                continue;
            }
            const isAwaitingVerification = b.status === "Pending_Payment" ||
                b.status === "Pending_Confirmation" ||
                b.paymentStatus === "Awaiting_Bank_Transfer" ||
                b.paymentStatus === "Proof_Submitted" ||
                b.paymentStatus === "Pending_WhatsApp";
            if (isAwaitingVerification) {
                pendingBankVerifyCount += 1;
                if (b.paymentStatus === "Proof_Submitted") {
                    proofSubmittedCount += 1;
                }
                ongoingCount += 1;
                continue;
            }
            totalRevenue += amount;
            if (b.status === "Completed" ||
                (b.departureDate && new Date(b.departureDate) < now)) {
                completedCount += 1;
            }
            else {
                ongoingCount += 1;
            }
        }
        res.status(200).json({
            hotelsCount,
            pendingHotelsCount,
            pendingPartnerAppsCount,
            totalBookings: bookings.length,
            totalRevenue: Math.round(totalRevenue * 100) / 100,
            ongoingCount,
            completedCount,
            canceledCount,
            pendingBankVerifyCount,
            proofSubmittedCount,
            pendingRefundCount,
            overduePayoutCount,
            whatsappPendingCount: pendingBankVerifyCount,
            unreadContactsCount,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getAdminDashboardStats = getAdminDashboardStats;
