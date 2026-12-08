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
exports.getPartnerDashboardStats = exports.togglePartnerHotelListing = exports.deletePartnerHotel = exports.submitPartnerRoomChanges = exports.updatePartnerHotel = exports.createPartnerHotel = exports.getPartnerHotels = void 0;
const Hotel_1 = __importStar(require("../infrastructure/schemas/Hotel"));
const PartnerProfile_1 = __importDefault(require("../infrastructure/schemas/PartnerProfile"));
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const Offer_1 = __importDefault(require("../infrastructure/schemas/Offer"));
const RoomBlock_1 = __importDefault(require("../infrastructure/schemas/RoomBlock"));
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const forbidden_error_1 = __importDefault(require("../domain/errors/forbidden-error"));
const hotel_1 = require("../domain/dtos/hotel");
const embedding_1 = require("./embedding");
const hotel_filters_1 = require("./hotel-filters");
const booking_helpers_1 = require("./booking-helpers");
const logger_1 = __importDefault(require("../infrastructure/logger"));
const getPartnerHotels = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const hotels = await Hotel_1.default.find({ ownerId: userId }).sort({ createdAt: -1 });
        res
            .status(200)
            .json(hotels.map((h) => (0, Hotel_1.normalizeHotelDoc)(h, { includePrivateContact: true })));
    }
    catch (error) {
        next(error);
    }
};
exports.getPartnerHotels = getPartnerHotels;
const createPartnerHotel = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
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
        const partnerProfile = await PartnerProfile_1.default.findOne({ userId }).lean();
        const resolvedPayoutBank = data.payoutBankDetails?.accountNumber
            ? data.payoutBankDetails
            : partnerProfile?.payoutBankDetails?.accountNumber
                ? partnerProfile.payoutBankDetails
                : data.payoutBankDetails;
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
            ownerId: userId,
            whatsappNumber: (data.whatsappNumber ||
                partnerProfile?.whatsappNumber ||
                "").replace(/[^0-9+]/g, ""),
            contactEmail: data.contactEmail || partnerProfile?.contactEmail || "",
            contactPhone: data.contactPhone || partnerProfile?.contactPhone || "",
            payoutBankDetails: resolvedPayoutBank,
            approvalStatus: "pending",
            isListed: true,
            commissionRate: null,
        });
        res
            .status(201)
            .json((0, Hotel_1.normalizeHotelDoc)(created, { includePrivateContact: true }));
    }
    catch (error) {
        next(error);
    }
};
exports.createPartnerHotel = createPartnerHotel;
const updatePartnerHotel = async (req, res, next) => {
    try {
        const hotelId = req.params.id;
        const userId = req?.auth?.userId;
        const existing = await Hotel_1.default.findById(hotelId);
        if (!existing) {
            throw new not_found_error_1.default("Hotel not found");
        }
        if (existing.ownerId !== userId) {
            throw new forbidden_error_1.default("You can only manage your own hotel properties");
        }
        const parsed = hotel_1.UpdateHotelDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const updatePayload = { ...parsed.data };
        delete updatePayload.commissionRate;
        delete updatePayload.approvalStatus;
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
        // Any edit to hotel details requires StayLux Admin re-verification before going live.
        // (Live room availability & blackout blocks use separate endpoints and apply immediately.)
        updatePayload.approvalStatus = "pending";
        updatePayload.rejectionReason = "";
        const updated = await Hotel_1.default.findByIdAndUpdate(hotelId, updatePayload, {
            new: true,
        });
        (0, hotel_filters_1.invalidateHotelFiltersCache)();
        (0, embedding_1.removeHotelVector)(hotelId).catch((err) => logger_1.default.warn("Vector cleanup warning on updatePartnerHotel:", err?.message ?? err));
        res.status(200).json({
            ...(0, Hotel_1.normalizeHotelDoc)(updated, { includePrivateContact: true }),
            verificationRequired: true,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updatePartnerHotel = updatePartnerHotel;
const submitPartnerRoomChanges = async (req, res, next) => {
    try {
        const hotelId = req.params.id;
        const userId = req?.auth?.userId;
        const existing = await Hotel_1.default.findById(hotelId);
        if (!existing) {
            throw new not_found_error_1.default("Hotel not found");
        }
        if (existing.ownerId !== userId) {
            throw new forbidden_error_1.default("You can only edit room categories and rooms for your own properties");
        }
        const parsed = hotel_1.SubmitRoomChangesDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors
                .map((e) => `${e.path.join(".")}: ${e.message}`)
                .join(", "));
        }
        const mode = parsed.data.roomOrganizationMode === "rooms_only"
            ? "rooms_only"
            : "categories";
        const normalizedRooms = (0, Hotel_1.normalizeRoomTypes)(parsed.data.roomTypes, existing.price || 100, mode);
        // If the hotel itself is still pending/rejected initial approval, update directly so Admin reviews the full property at once.
        // If the hotel is already approved & live, stage the room/category edits in pendingRoomChanges so the live listing stays bookable until Admin approves.
        if (existing.approvalStatus !== "approved") {
            existing.roomOrganizationMode = mode;
            existing.roomTypes = normalizedRooms;
            const minRoomPrice = Math.min(...normalizedRooms
                .map((r) => Number(r.price) || 0)
                .filter((p) => p > 0));
            if (minRoomPrice > 0) {
                existing.price = minRoomPrice;
            }
            existing.approvalStatus = "pending";
            existing.pendingRoomChanges = {
                status: "none",
                roomOrganizationMode: mode,
                roomTypes: [],
                note: "",
                rejectionReason: "",
                submittedAt: null,
                submittedBy: null,
                reviewedAt: null,
                reviewedBy: null,
            };
            await existing.save();
            res.status(200).json({
                message: "Rooms updated and included in your pending property submission for Admin approval.",
                hotel: (0, Hotel_1.normalizeHotelDoc)(existing, { includePrivateContact: true }),
            });
            return;
        }
        existing.pendingRoomChanges = {
            status: "pending",
            roomOrganizationMode: mode,
            roomTypes: normalizedRooms,
            note: parsed.data.note || "",
            rejectionReason: "",
            submittedAt: new Date(),
            submittedBy: userId,
            reviewedAt: null,
            reviewedBy: null,
        };
        await existing.save();
        const adminChannels = await (0, booking_helpers_1.getAdminContactChannels)();
        (0, booking_helpers_1.sendBookingEmail)({
            to: adminChannels.adminEmail,
            subject: `Room & Category Update Request — ${existing.name}`,
            heading: "Hotel Partner Submitted Room / Category Changes for Approval",
            bookingRef: `ROOMS-${String(existing._id).slice(-6).toUpperCase()}`,
            hotelName: existing.name,
            roomName: mode === "rooms_only"
                ? `Rooms Only (${normalizedRooms.length} named room${normalizedRooms.length > 1 ? "s" : ""})`
                : `Categorized Rooms (${normalizedRooms.length} categor${normalizedRooms.length > 1 ? "ies" : "y"})`,
            roomsCount: normalizedRooms.reduce((sum, r) => sum + (Number(r.totalRooms) || 0), 0),
            arrivalDate: new Date(),
            departureDate: new Date(),
            totalPrice: Math.min(...normalizedRooms
                .map((r) => Number(r.price) || 0)
                .filter((p) => p > 0)) || existing.price || 0,
            priceLabel: "Lowest Proposed Rate",
            statusLabel: "Pending Admin Approval",
            extraNote: parsed.data.note
                ? `Partner Note: ${parsed.data.note} — Review and approve or reject in Admin Console → Properties.`
                : "Review the side-by-side room/category changes in Admin Console → Properties.",
        }).catch(() => { });
        res.status(200).json({
            message: "Room & category changes submitted for StayLux Admin approval! Your current live rooms stay active until approved.",
            hotel: (0, Hotel_1.normalizeHotelDoc)(existing, { includePrivateContact: true }),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.submitPartnerRoomChanges = submitPartnerRoomChanges;
const deletePartnerHotel = async (req, res, next) => {
    try {
        const hotelId = req.params.id;
        const userId = req?.auth?.userId;
        const existing = await Hotel_1.default.findById(hotelId);
        if (!existing) {
            throw new not_found_error_1.default("Hotel not found");
        }
        if (existing.ownerId !== userId) {
            throw new forbidden_error_1.default("You can only delete your own hotel properties");
        }
        await (0, booking_helpers_1.syncBookingLifecycleStatuses)({ hotelId });
        const now = new Date();
        const [activeStays, unsettledPayouts] = await Promise.all([
            Booking_1.default.countDocuments({
                hotelId,
                status: { $in: ["Confirmed", "Checked_In", "Ongoing"] },
                departureDate: { $gte: now },
            }),
            Booking_1.default.countDocuments({
                hotelId,
                payoutStatus: { $in: ["Escrow_Held", "Payable", "Overdue"] },
            }),
        ]);
        if (activeStays > 0) {
            throw new validation_error_1.default(`Cannot delete "${existing.name}" while ${activeStays} confirmed upcoming stay(s) exist. Pause the listing instead until guests have checked out.`);
        }
        if (unsettledPayouts > 0) {
            throw new validation_error_1.default(`Cannot delete "${existing.name}" while ${unsettledPayouts} booking payout(s) are still pending settlement from StayLux Admin.`);
        }
        await Promise.all([
            Booking_1.default.updateMany({
                hotelId,
                status: { $in: ["Pending_Payment", "Pending_Confirmation"] },
            }, {
                $set: {
                    status: "Canceled",
                    paymentStatus: "Expired",
                    payoutStatus: "Voided",
                    commissionStatus: "Waived",
                    canceledBy: "hotel",
                    cancellationReason: "Property removed by hotel partner",
                },
            }),
            RoomBlock_1.default.deleteMany({ hotelId }),
            Offer_1.default.updateMany({ hotelId }, { $set: { isActive: false } }),
            Hotel_1.default.findByIdAndDelete(hotelId),
        ]);
        (0, hotel_filters_1.invalidateHotelFiltersCache)();
        (0, embedding_1.removeHotelVector)(hotelId).catch((err) => logger_1.default.warn("Vector cleanup warning on deletePartnerHotel:", err?.message ?? err));
        res.status(200).json({ message: "Hotel deleted successfully" });
    }
    catch (error) {
        next(error);
    }
};
exports.deletePartnerHotel = deletePartnerHotel;
const togglePartnerHotelListing = async (req, res, next) => {
    try {
        const hotelId = req.params.id;
        const userId = req?.auth?.userId;
        const existing = await Hotel_1.default.findById(hotelId);
        if (!existing) {
            throw new not_found_error_1.default("Hotel not found");
        }
        if (existing.ownerId !== userId) {
            throw new forbidden_error_1.default("You can only manage your own hotel properties");
        }
        existing.isListed =
            typeof req.body?.isListed === "boolean"
                ? req.body.isListed
                : !existing.isListed;
        await existing.save();
        (0, hotel_filters_1.invalidateHotelFiltersCache)();
        if (existing.isListed && existing.approvalStatus === "approved") {
            (0, embedding_1.upsertHotelVector)(existing).catch(() => { });
        }
        else {
            (0, embedding_1.removeHotelVector)(hotelId).catch(() => { });
        }
        res
            .status(200)
            .json((0, Hotel_1.normalizeHotelDoc)(existing, { includePrivateContact: true }));
    }
    catch (error) {
        next(error);
    }
};
exports.togglePartnerHotelListing = togglePartnerHotelListing;
const getPartnerDashboardStats = async (req, res, next) => {
    try {
        const userId = req?.auth?.userId;
        const myHotels = await Hotel_1.default.find({ ownerId: userId });
        const hotelIds = myHotels.map((h) => h._id);
        const bookings = hotelIds.length > 0
            ? await Booking_1.default.find({ hotelId: { $in: hotelIds } })
            : [];
        if (bookings.length > 0) {
            await (0, booking_helpers_1.syncBookingLifecycleStatuses)(bookings);
        }
        const now = new Date();
        let grossRevenue = 0;
        let netEarnings = 0;
        let totalCommissionDeducted = 0;
        let payoutEscrow = 0;
        let payoutPayable = 0;
        let payoutOverdue = 0;
        let payoutPaid = 0;
        let pendingConfirmCount = 0;
        let activeBookingsCount = 0;
        let completedCount = 0;
        let canceledCount = 0;
        for (const b of bookings) {
            const amount = Number(b.finalAmount ?? b.payment) || 0;
            const commAmount = Number(b.commissionAmount) || 0;
            const net = typeof b.hotelNetAmount === "number" && b.hotelNetAmount >= 0
                ? Number(b.hotelNetAmount)
                : Math.max(0, amount - commAmount);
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
                pendingConfirmCount += 1;
                activeBookingsCount += 1;
                continue;
            }
            grossRevenue += amount;
            netEarnings += net;
            totalCommissionDeducted += commAmount;
            if (amount <= 0 || net <= 0) {
                // $0 bookings never generate payable or overdue partner payouts
            }
            else {
                const pStatus = b.payoutStatus || "Escrow_Held";
                if (pStatus === "Paid_To_Hotel") {
                    payoutPaid += net;
                }
                else if (pStatus === "Overdue") {
                    payoutOverdue += net;
                    payoutPayable += net;
                }
                else if (pStatus === "Payable") {
                    payoutPayable += net;
                }
                else if (pStatus === "Escrow_Held") {
                    payoutEscrow += net;
                }
            }
            if (b.status === "Completed" ||
                (b.departureDate && new Date(b.departureDate) < now)) {
                completedCount += 1;
            }
            else {
                activeBookingsCount += 1;
            }
        }
        const totalRooms = myHotels.reduce((sum, h) => sum +
            (h.roomTypes || []).reduce((rSum, rt) => rSum + (Number(rt.totalRooms) || 0), 0), 0);
        const round2 = (n) => Math.round(n * 100) / 100;
        res.status(200).json({
            hotelsCount: myHotels.length,
            approvedHotelsCount: myHotels.filter((h) => h.approvalStatus === "approved").length,
            pendingHotelsCount: myHotels.filter((h) => h.approvalStatus === "pending").length,
            totalRooms,
            totalBookings: bookings.length,
            grossRevenue: round2(grossRevenue),
            netEarnings: round2(netEarnings),
            commissionDeducted: round2(totalCommissionDeducted),
            commissionDue: round2(payoutPayable),
            commissionPaid: round2(payoutPaid),
            payoutEscrow: round2(payoutEscrow),
            payoutPayable: round2(payoutPayable),
            payoutOverdue: round2(payoutOverdue),
            payoutPaid: round2(payoutPaid),
            pendingConfirmCount,
            activeBookingsCount,
            completedCount,
            canceledCount,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getPartnerDashboardStats = getPartnerDashboardStats;
