import mongoose from "mongoose";
import logger from "./logger";

let connectionPromise: Promise<typeof mongoose> | null = null;

const connectDB = async (): Promise<boolean> => {
  try {
    if (mongoose.connection.readyState === 1) {
      return true;
    }

    const MONGODB_URL = process.env.MONGODB_URL;
    if (!MONGODB_URL) {
      throw new Error("MONGODB_URL is not set");
    }

    if (
      !connectionPromise ||
      mongoose.connection.readyState === 0 ||
      mongoose.connection.readyState === 3
    ) {
      connectionPromise = mongoose.connect(MONGODB_URL, {
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
        socketTimeoutMS: 10000,
        maxPoolSize: 5,
      });
    }

    await connectionPromise;
    logger.info("Connected to the database.");
    return Number(mongoose.connection.readyState) === 1;
  } catch (error) {
    connectionPromise = null;
    logger.error("Error connecting to the database:", error);
    return false;
  }
};

export default connectDB;
