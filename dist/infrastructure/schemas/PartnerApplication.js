"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const partnerApplicationSchema = new mongoose_1.default.Schema({
    userId: {
        type: String,
        required: false,
        default: null,
        index: true,
    },
    applicantName: {
        type: String,
        required: true,
        trim: true,
    },
    applicantEmail: {
        type: String,
        required: true,
        trim: true,
    },
    businessName: {
        type: String,
        required: true,
        trim: true,
    },
    contactEmail: {
        type: String,
        required: true,
        trim: true,
    },
    contactPhone: {
        type: String,
        required: true,
        trim: true,
    },
    whatsappNumber: {
        type: String,
        required: true,
        trim: true,
    },
    city: {
        type: String,
        required: true,
        trim: true,
    },
    country: {
        type: String,
        default: "",
        trim: true,
    },
    propertyCount: {
        type: Number,
        default: 1,
        min: 1,
    },
    notes: {
        type: String,
        default: "",
        trim: true,
    },
    status: {
        type: String,
        enum: ["pending", "approved", "rejected"],
        default: "pending",
        index: true,
    },
    reviewedBy: {
        type: String,
        default: null,
    },
    reviewedAt: {
        type: Date,
        default: null,
    },
    rejectionReason: {
        type: String,
        default: "",
        trim: true,
    },
}, { timestamps: true });
exports.default = mongoose_1.default.model("PartnerApplication", partnerApplicationSchema);
