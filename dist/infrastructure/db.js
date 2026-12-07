"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const logger_1 = __importDefault(require("./logger"));
let connectionPromise = null;
const connectDB = async () => {
    try {
        if (mongoose_1.default.connection.readyState === 1) {
            return true;
        }
        const MONGODB_URL = process.env.MONGODB_URL;
        if (!MONGODB_URL) {
            throw new Error("MONGODB_URL is not set");
        }
        if (!connectionPromise ||
            mongoose_1.default.connection.readyState === 0 ||
            mongoose_1.default.connection.readyState === 3) {
            connectionPromise = mongoose_1.default.connect(MONGODB_URL, {
                serverSelectionTimeoutMS: 5000,
                connectTimeoutMS: 5000,
                socketTimeoutMS: 10000,
                maxPoolSize: 5,
            });
        }
        await connectionPromise;
        logger_1.default.info("Connected to the database.");
        return Number(mongoose_1.default.connection.readyState) === 1;
    }
    catch (error) {
        connectionPromise = null;
        logger_1.default.error("Error connecting to the database:", error);
        return false;
    }
};
exports.default = connectDB;
