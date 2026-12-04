import { HOUR_IN_MS as HOUR, MINUTE_IN_MS as MINUTE } from "./time.js";

export const RATE_LIMITS = Object.freeze({
  api: { windowMs: 15 * MINUTE, limit: 600 },
  loginByIp: { windowMs: 15 * MINUTE, limit: 10 },
  loginByEmail: { windowMs: 15 * MINUTE, limit: 10 },
  register: { windowMs: HOUR, limit: 5 },
  refresh: { windowMs: 15 * MINUTE, limit: 60 },
  verifyEmail: { windowMs: 15 * MINUTE, limit: 10 },
  resendVerification: { windowMs: HOUR, limit: 5 },
  forgotPasswordByIp: { windowMs: HOUR, limit: 5 },
  forgotPasswordByEmail: { windowMs: HOUR, limit: 3 },
  resetPassword: { windowMs: 15 * MINUTE, limit: 10 },
  passwordCheck: { windowMs: 15 * MINUTE, limit: 10 },
  emailChange: { windowMs: HOUR, limit: 5 },
  confirmEmailChange: { windowMs: 15 * MINUTE, limit: 10 },
  accessTokenAuth: { windowMs: 15 * MINUTE, limit: 20 },
});
