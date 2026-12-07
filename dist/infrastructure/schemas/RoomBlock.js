"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const roomBlockSchema = new mongoose_1.default.Schema({
    hotelId: {
        type: mongoose_1.default.Schema.Types.ObjectId,
        ref: "Hotel",
        required: true,
        index: true,
    },
    roomKey: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
    },
    startDate: {
        type: Date,
        required: true,
    },
    endDate: {
        type: Date,
        required: true,
    },
    blockedRooms: {
        type: Number,
        required: true,
        min: 1,
    },
    reason: {
        type: String,
        default: "Manual block / Offline reservation",
        trim: true,
    },
    createdBy: {
        type: String,
        required: true,
    },
}, { timestamps: true });
roomBlockSchema.index({ hotelId: 1, roomKey: 1, startDate: 1, endDate: 1 });
exports.default = mongoose_1.default.model("RoomBlock", roomBlockSchema);
