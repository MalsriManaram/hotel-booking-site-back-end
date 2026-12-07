"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logger = void 0;
const isProduction = () => String(process.env.NODE_ENV || process.env.ENV || "").toLowerCase() ===
    "production";
/**
 * Environment-aware logger.
 * Suppresses all development diagnostics (debug/info/warn and raw error stacks)
 * when NODE_ENV=production.
 */
exports.logger = {
    debug: (...args) => {
        if (!isProduction()) {
            console.debug(...args);
        }
    },
    info: (...args) => {
        if (!isProduction()) {
            console.info(...args);
        }
    },
    warn: (...args) => {
        if (!isProduction()) {
            console.warn(...args);
        }
    },
    error: (context, err) => {
        if (!isProduction()) {
            if (err !== undefined) {
                console.error(context, err);
            }
            else {
                console.error(context);
            }
        }
    },
};
exports.default = exports.logger;
