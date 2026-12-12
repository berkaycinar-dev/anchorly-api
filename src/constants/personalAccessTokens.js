import { MINUTE_IN_MS } from "./time.js";

// What a personal access token may do. Reading and writing user data are
// separate scopes; account, settings, sessions, export, import and token
// management are never reachable with a personal access token.
export const ACCESS_TOKEN_SCOPES = [
  "tasks:read",
  "tasks:write",
  "projects:read",
  "projects:write",
  "routines:read",
  "routines:write",
];

export const ACCESS_TOKEN_PREFIX = "anc_";

// Characters after the prefix that are stored in plain text so the user can
// tell tokens apart.
export const ACCESS_TOKEN_VISIBLE_CHARACTERS = 6;

export const ACCESS_TOKEN_EXPIRY_DAYS = [7, 30, 90, 365];

// Lifetime when a request leaves expiresInDays out. A token that never
// expires has to be asked for with an explicit null.
export const DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS = 90;

export const MAX_ACTIVE_ACCESS_TOKENS = 10;

// last_used_at is written at most this often per token.
export const ACCESS_TOKEN_LAST_USED_INTERVAL_MS = 5 * MINUTE_IN_MS;
