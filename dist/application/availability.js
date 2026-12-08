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
exports.deleteRoomBlock = exports.createRoomBlock = exports.updatePartnerRoomInventory = exports.getPartnerHotelInventory = exports.INACTIVE_BOOKING_STATUSES = void 0;
exports.toDateKey = toDateKey;
exports.startOfDay = startOfDay;
exports.findMatchingRoomType = findMatchingRoomType;
exports.computeNightlyOccupancyMap = computeNightlyOccupancyMap;
exports.assertRoomAvailability = assertRoomAvailability;
const zod_1 = require("zod");
const Hotel_1 = __importStar(require("../infrastructure/schemas/Hotel"));
const Booking_1 = __importDefault(require("../infrastructure/schemas/Booking"));
const RoomBlock_1 = __importDefault(require("../infrastructure/schemas/RoomBlock"));
const not_found_error_1 = __importDefault(require("../domain/errors/not-found-error"));
const forbidden_error_1 = __importDefault(require("../domain/errors/forbidden-error"));
const validation_error_1 = __importDefault(require("../domain/errors/validation-error"));
const authorization_middleware_1 = require("../api/middlewares/authorization-middleware");
const embedding_1 = require("./embedding");
const hotel_filters_1 = require("./hotel-filters");
const booking_helpers_1 = require("./booking-helpers");
exports.INACTIVE_BOOKING_STATUSES = ["Canceled", "No_Show", "Expired"];
function toDateKey(d) {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}
function startOfDay(input) {
    if (typeof input === "string") {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
        if (match) {
            return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0);
        }
    }
    const d = new Date(input);
    d.setHours(0, 0, 0, 0);
    return d;
}
function findMatchingRoomType(roomTypes, requestedKeyOrType) {
    const needle = String(requestedKeyOrType || "").trim().toLowerCase();
    if (!needle)
        return roomTypes[0] || null;
    return (roomTypes.find((r) => (r.roomKey || "").toLowerCase() === needle) ||
        roomTypes.find((r) => (r.type || "").toLowerCase() === needle) ||
        roomTypes.find((r) => (r.name || "").toLowerCase() === needle) ||
        null);
}
async function computeNightlyOccupancyMap(hotelId, roomTypes, windowStart, windowEnd) {
    // Release any expired 12-hour unpaid holds or overdue slip resubmissions before checking inventory
    await (0, booking_helpers_1.expireOverdueUnpaidBookings)({ hotelId });
    const [activeBookings, blocks] = await Promise.all([
        Booking_1.default.find({
            hotelId,
            status: { $nin: exports.INACTIVE_BOOKING_STATUSES },
            arrivalDate: { $lt: windowEnd },
            departureDate: { $gt: windowStart },
        }, { arrivalDate: 1, departureDate: 1, roomType: 1, roomKey: 1, roomsCount: 1 }),
        RoomBlock_1.default.find({
            hotelId,
            startDate: { $lte: windowEnd },
            endDate: { $gte: windowStart },
        }),
    ]);
    const bookedByDate = {};
    const blockedByDate = {};
    for (const b of activeBookings) {
        const matched = findMatchingRoomType(roomTypes, b.roomKey || b.roomType);
        const key = matched ? matched.roomKey : (b.roomKey || b.roomType || "single").toLowerCase();
        const qty = Math.max(1, Number(b.roomsCount) || 1);
        const s = startOfDay(b.arrivalDate);
        const e = startOfDay(b.departureDate);
        const cursor = new Date(Math.max(s.getTime(), windowStart.getTime()));
        const stop = new Date(Math.min(e.getTime(), windowEnd.getTime()));
        while (cursor < stop) {
            const dk = toDateKey(cursor);
            if (!bookedByDate[dk])
                bookedByDate[dk] = {};
            bookedByDate[dk][key] = (bookedByDate[dk][key] || 0) + qty;
            cursor.setDate(cursor.getDate() + 1);
        }
    }
    for (const blk of blocks) {
        const matched = findMatchingRoomType(roomTypes, blk.roomKey);
        const key = matched ? matched.roomKey : String(blk.roomKey || "").toLowerCase();
        const qty = Math.max(1, Number(blk.blockedRooms) || 1);
        const s = startOfDay(blk.startDate);
        // RoomBlock endDate is inclusive
        const eInclusive = startOfDay(blk.endDate);
        const eExclusive = new Date(eInclusive);
        eExclusive.setDate(eExclusive.getDate() + 1);
        const cursor = new Date(Math.max(s.getTime(), windowStart.getTime()));
        const stop = new Date(Math.min(eExclusive.getTime(), windowEnd.getTime()));
        while (cursor < stop) {
            const dk = toDateKey(cursor);
            if (!blockedByDate[dk])
                blockedByDate[dk] = {};
            blockedByDate[dk][key] = (blockedByDate[dk][key] || 0) + qty;
            cursor.setDate(cursor.getDate() + 1);
        }
    }
    return { bookedByDate, blockedByDate, blocks };
}
async function assertRoomAvailability(params) {
    const { hotelId, roomTypes, matchedRoom, arrival, departure, roomsCount } = params;
    if (matchedRoom.isActive === false) {
        throw new validation_error_1.default(`${matchedRoom.name} is currently paused and not accepting bookings.`);
    }
    const totalRooms = Math.max(0, Number(matchedRoom.totalRooms) || 0);
    if (totalRooms < roomsCount) {
        throw new validation_error_1.default(`Only ${totalRooms} ${matchedRoom.name} room(s) exist at this property.`);
    }
    const start = startOfDay(arrival);
    const end = startOfDay(departure);
    const { bookedByDate, blockedByDate } = await computeNightlyOccupancyMap(hotelId, roomTypes, start, end);
    const key = matchedRoom.roomKey || matchedRoom.type;
    const cursor = new Date(start);
    while (cursor < end) {
        const dk = toDateKey(cursor);
        const booked = bookedByDate[dk]?.[key] || 0;
        const blocked = blockedByDate[dk]?.[key] || 0;
        const remaining = Math.max(0, totalRooms - booked - blocked);
        if (remaining < roomsCount) {
            throw new validation_error_1.default(remaining === 0
                ? `No ${matchedRoom.name} availability left on ${dk}. Please try another room category or dates.`
                : `Only ${remaining} ${matchedRoom.name} room(s) left on ${dk} (you requested ${roomsCount}).`);
        }
        cursor.setDate(cursor.getDate() + 1);
    }
}
async function assertCanManageHotel(req, hotelId) {
    const hotelDoc = await Hotel_1.default.findById(hotelId);
    if (!hotelDoc) {
        throw new not_found_error_1.default("Hotel not found");
    }
    const userId = req?.auth?.userId;
    const isAdminReq = await (0, authorization_middleware_1.checkIsAdminRequest)(req);
    if (!isAdminReq && hotelDoc.ownerId !== userId) {
        throw new forbidden_error_1.default("You can only manage inventory for your own hotels");
    }
    return hotelDoc;
}
const getPartnerHotelInventory = async (req, res, next) => {
    try {
        const hotelId = req.params.id;
        const hotelDoc = await assertCanManageHotel(req, hotelId);
        const hotel = (0, Hotel_1.normalizeHotelDoc)(hotelDoc, { includePrivateContact: true });
        const roomTypes = hotel.roomTypes || [];
        const days = Math.min(90, Math.max(7, Number(req.query.days) || 21));
        const windowStart = startOfDay(req.query.startDate ? String(req.query.startDate) : new Date());
        const windowEnd = new Date(windowStart);
        windowEnd.setDate(windowEnd.getDate() + days);
        const { bookedByDate, blockedByDate, blocks } = await computeNightlyOccupancyMap(hotelId, roomTypes, windowStart, windowEnd);
        const calendar = [];
        const cursor = new Date(windowStart);
        while (cursor < windowEnd) {
            const dk = toDateKey(cursor);
            const dayEntry = {};
            for (const rt of roomTypes) {
                const key = rt.roomKey || rt.type;
                const total = Math.max(0, Number(rt.totalRooms) || 0);
                const booked = bookedByDate[dk]?.[key] || 0;
                const blocked = Math.min(total, blockedByDate[dk]?.[key] || 0);
                const available = rt.isActive === false ? 0 : Math.max(0, total - booked - blocked);
                dayEntry[key] = {
                    total,
                    booked,
                    blocked,
                    available,
                    isActive: rt.isActive !== false,
                };
            }
            calendar.push({ date: dk, rooms: dayEntry });
            cursor.setDate(cursor.getDate() + 1);
        }
        const upcomingBlocks = await RoomBlock_1.default.find({
            hotelId,
            endDate: { $gte: startOfDay(new Date()) },
        }).sort({ startDate: 1 });
        res.status(200).json({
            hotelId,
            hotelName: hotel.name,
            roomOrganizationMode: hotel.roomOrganizationMode || "categories",
            pendingRoomChanges: hotel.pendingRoomChanges || null,
            roomTypes,
            calendar,
            blocks: upcomingBlocks.length ? upcomingBlocks : blocks,
        });
    }
    catch (error) {
        next(error);
    }
};
exports.getPartnerHotelInventory = getPartnerHotelInventory;
const UpdateRoomInventoryDTO = zod_1.z.object({
    roomTypes: zod_1.z
        .array(zod_1.z.object({
        roomKey: zod_1.z.string().optional(),
        type: zod_1.z.string().trim().max(60).optional().default("custom"),
        categoryLabel: zod_1.z.string().trim().max(80).optional().default(""),
        name: zod_1.z.string().min(1),
        description: zod_1.z.string().optional().default(""),
        price: zod_1.z.coerce.number().min(1),
        capacityAdults: zod_1.z.coerce.number().min(1).default(2),
        capacityChildren: zod_1.z.coerce.number().min(0).default(1),
        totalRooms: zod_1.z.coerce.number().min(0),
        isActive: zod_1.z.boolean().optional().default(true),
    }))
        .min(1, "At least one room is required"),
});
const updatePartnerRoomInventory = async (req, res, next) => {
    try {
        const hotelId = req.params.id;
        const hotelDoc = await assertCanManageHotel(req, hotelId);
        const parsed = UpdateRoomInventoryDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const mode = hotelDoc.roomOrganizationMode === "rooms_only"
            ? "rooms_only"
            : "categories";
        // Instant availability endpoint updates only room counts (totalRooms) & active/paused status
        // on existing approved rooms so room names, categories, and pricing still go through Admin approval.
        const isAdminReq = await (0, authorization_middleware_1.checkIsAdminRequest)(req);
        const existingRooms = Array.isArray(hotelDoc.roomTypes)
            ? hotelDoc.roomTypes
            : [];
        let nextRooms;
        if (isAdminReq || existingRooms.length === 0) {
            nextRooms = (0, Hotel_1.normalizeRoomTypes)(parsed.data.roomTypes, hotelDoc.price, mode);
        }
        else {
            const incomingByKey = new Map(parsed.data.roomTypes.map((r) => [
                String(r.roomKey || r.name || "").toLowerCase(),
                r,
            ]));
            nextRooms = existingRooms.map((existing) => {
                const match = incomingByKey.get(String(existing.roomKey || "").toLowerCase()) ||
                    incomingByKey.get(String(existing.name || "").toLowerCase());
                if (!match)
                    return existing;
                return {
                    ...(typeof existing.toObject === "function"
                        ? existing.toObject()
                        : existing),
                    totalRooms: Math.max(0, Number(match.totalRooms) || 0),
                    isActive: match.isActive !== false,
                };
            });
        }
        const normalized = (0, Hotel_1.normalizeRoomTypes)(nextRooms, hotelDoc.price, mode);
        const activePrices = normalized
            .filter((r) => r.isActive && r.price > 0)
            .map((r) => r.price);
        const allPrices = normalized.map((r) => r.price).filter((p) => p > 0);
        const minPrice = activePrices.length > 0
            ? Math.min(...activePrices)
            : allPrices.length > 0
                ? Math.min(...allPrices)
                : hotelDoc.price;
        hotelDoc.roomTypes = normalized;
        hotelDoc.price = minPrice;
        await hotelDoc.save();
        (0, hotel_filters_1.invalidateHotelFiltersCache)();
        if (hotelDoc.approvalStatus === "approved") {
            (0, embedding_1.upsertHotelVector)(hotelDoc).catch(() => { });
        }
        res.status(200).json({
            message: "Room availability updated instantly",
            hotel: (0, Hotel_1.normalizeHotelDoc)(hotelDoc, { includePrivateContact: true }),
        });
    }
    catch (error) {
        next(error);
    }
};
exports.updatePartnerRoomInventory = updatePartnerRoomInventory;
const CreateBlockDTO = zod_1.z.object({
    roomKey: zod_1.z.string().min(1, "Room category is required"),
    startDate: zod_1.z.string().min(1, "Start date is required"),
    endDate: zod_1.z.string().min(1, "End date is required"),
    blockedRooms: zod_1.z.coerce.number().min(1, "Block at least 1 room"),
    reason: zod_1.z.string().max(200).optional().default("Manual block / Walk-in"),
});
const createRoomBlock = async (req, res, next) => {
    try {
        const hotelId = req.params.id;
        const userId = req?.auth?.userId;
        const hotelDoc = await assertCanManageHotel(req, hotelId);
        const hotel = (0, Hotel_1.normalizeHotelDoc)(hotelDoc);
        const parsed = CreateBlockDTO.safeParse(req.body);
        if (!parsed.success) {
            throw new validation_error_1.default(parsed.error.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join(", "));
        }
        const matched = findMatchingRoomType(hotel.roomTypes || [], parsed.data.roomKey);
        if (!matched) {
            throw new validation_error_1.default("Selected room category does not exist on this hotel");
        }
        const start = startOfDay(parsed.data.startDate);
        const end = startOfDay(parsed.data.endDate);
        if (isNaN(start.getTime()) || isNaN(end.getTime())) {
            throw new validation_error_1.default("Invalid start or end date");
        }
        if (end < start) {
            throw new validation_error_1.default("End date cannot be before start date");
        }
        const cappedRooms = Math.min(Math.max(1, Number(matched.totalRooms) || 1), parsed.data.blockedRooms);
        const block = await RoomBlock_1.default.create({
            hotelId,
            roomKey: matched.roomKey,
            startDate: start,
            endDate: end,
            blockedRooms: cappedRooms,
            reason: parsed.data.reason || "Manual block / Walk-in",
            createdBy: userId,
        });
        res.status(201).json({ message: "Room block added", block });
    }
    catch (error) {
        next(error);
    }
};
exports.createRoomBlock = createRoomBlock;
const deleteRoomBlock = async (req, res, next) => {
    try {
        const { id: hotelId, blockId } = req.params;
        await assertCanManageHotel(req, hotelId);
        const deleted = await RoomBlock_1.default.findOneAndDelete({
            _id: blockId,
            hotelId,
        });
        if (!deleted) {
            throw new not_found_error_1.default("Room block not found");
        }
        res.status(200).json({ message: "Room block removed" });
    }
    catch (error) {
        next(error);
    }
};
exports.deleteRoomBlock = deleteRoomBlock;
