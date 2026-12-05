import { DAY_IN_MS, HOUR_IN_MS, MINUTE_IN_MS } from "./time.js";
import { ACCESS_TOKEN_SCOPES } from "./personalAccessTokens.js";

// OAuth 2.1 for remote MCP clients such as Claude's custom connectors. A
// grant reuses the personal access token scopes, so the same scope checks
// guard both kinds of token.
export const OAUTH_SCOPES = ACCESS_TOKEN_SCOPES;

// Clients may ask for this to get a refresh token. Every grant gets one, so
// it is accepted and dropped.
export const OAUTH_OFFLINE_ACCESS_SCOPE = "offline_access";

export const OAUTH_ACCESS_TOKEN_PREFIX = "anco_";
export const OAUTH_REFRESH_TOKEN_PREFIX = "ancr_";
export const OAUTH_CODE_PREFIX = "ancc_";

export const OAUTH_ACCESS_TOKEN_TTL_MS = HOUR_IN_MS;
export const OAUTH_REFRESH_TOKEN_TTL_MS = 30 * DAY_IN_MS;
export const OAUTH_CODE_TTL_MS = 5 * MINUTE_IN_MS;
export const OAUTH_REQUEST_TTL_SECONDS = 10 * 60;

// A refresh token that was just replaced still works this long, so a client
// whose refresh response was lost can try again.
export const OAUTH_REFRESH_REUSE_GRACE_MS = 2 * MINUTE_IN_MS;

// last_used_at is written at most this often per grant.
export const OAUTH_LAST_USED_INTERVAL_MS = 5 * MINUTE_IN_MS;

export const OAUTH_GRANT_TYPES = ["authorization_code", "refresh_token"];

export const OAUTH_MAX_REDIRECT_URIS = 10;

// Client ID Metadata Documents are fetched from these hosts only.
export const DEFAULT_OAUTH_CIMD_HOSTS = ["claude.ai"];
export const OAUTH_CIMD_TIMEOUT_MS = 5000;
export const OAUTH_CIMD_MAX_BYTES = 5 * 1024;
export const OAUTH_CIMD_CACHE_MS = 10 * MINUTE_IN_MS;
