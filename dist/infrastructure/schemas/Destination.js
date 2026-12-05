"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const destinationSchema = new mongoose_1.default.Schema({
    city: {
        type: String,
        required: true,
        trim: true,
    },
    country: {
        type: String,
        required: true,
        trim: true,
    },
    filterKey: {
        type: String,
        required: true,
        trim: true,
    },
    vibe: {
        type: String,
        default: "Curated Luxury",
        trim: true,
    },
    bestSeason: {
        type: String,
        default: "Year-round",
        trim: true,
    },
    image: {
        type: String,
        required: true,
    },
    summary: {
        type: String,
        required: true,
        trim: true,
    },
    highlights: {
        type: [String],
        default: [],
    },
    order: {
        type: Number,
        default: 0,
    },
    isActive: {
        type: Boolean,
        default: true,
    },
}, { timestamps: true });
exports.default = mongoose_1.default.model("Destination", destinationSchema);
