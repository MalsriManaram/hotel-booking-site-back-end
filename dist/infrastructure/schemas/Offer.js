"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const offerSchema = new mongoose_1.default.Schema({
    code: {
        type: String,
        required: true,
        unique: true,
        uppercase: true,
        trim: true,
    },
    title: {
        type: String,
        required: true,
        trim: true,
    },
    subtitle: {
        type: String,
        default: "",
        trim: true,
    },
    discountPercent: {
        type: Number,
        required: true,
        min: 1,
        max: 90,
    },
    minNights: {
        type: Number,
        default: 1,
        min: 1,
    },
    allowedRoomTypes: {
        type: [String],
        default: [],
    },
    validUntil: {
        type: Date,
        default: null,
    },
    maxUses: {
        type: Number,
        default: 0,
        min: 0,
    },
    usedCount: {
        type: Number,
        default: 0,
        min: 0,
    },
    isActive: {
        type: Boolean,
        default: true,
    },
    theme: {
        type: String,
        enum: ["obsidian", "gold", "charcoal"],
        default: "obsidian",
    },
    scope: {
        type: String,
        enum: ["platform", "hotel"],
        default: "platform",
        index: true,
    },
    hotelId: {
        type: mongoose_1.default.Schema.Types.ObjectId,
        ref: "Hotel",
        default: null,
        index: true,
    },
    createdBy: {
        type: String,
        default: null,
    },
    fundedBy: {
        type: String,
        enum: ["platform", "hotel"],
        default: "platform",
    },
}, { timestamps: true });
exports.default = mongoose_1.default.model("Offer", offerSchema);
