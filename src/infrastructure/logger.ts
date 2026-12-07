const isProduction = () =>
  String(process.env.NODE_ENV || process.env.ENV || "").toLowerCase() ===
  "production";

/**
 * Environment-aware logger.
 * Suppresses all development diagnostics (debug/info/warn and raw error stacks)
 * when NODE_ENV=production.
 */
export const logger = {
  debug: (...args: unknown[]) => {
    if (!isProduction()) {
      console.debug(...args);
    }
  },
  info: (...args: unknown[]) => {
    if (!isProduction()) {
      console.info(...args);
    }
  },
  warn: (...args: unknown[]) => {
    if (!isProduction()) {
      console.warn(...args);
    }
  },
  error: (context: string, err?: unknown) => {
    if (!isProduction()) {
      if (err !== undefined) {
        console.error(context, err);
      } else {
        console.error(context);
      }
    }
  },
};

export default logger;
