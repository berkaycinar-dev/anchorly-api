import { createHash, timingSafeEqual } from "node:crypto";
import {
  OAUTH_OFFLINE_ACCESS_SCOPE,
  OAUTH_SCOPES,
} from "../constants/oauth.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

export class OAuthError extends Error {
  constructor(error, description, status = 400) {
    super(description);
    this.name = "OAuthError";
    this.error = error;
    this.status = status;
  }

  toJSON() {
    return { error: this.error, error_description: this.message };
  }
}

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function isLoopbackRedirect(url) {
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

// Redirect URIs a client may register: https, or http on a loopback address
// for native apps such as Claude Code. No fragments.
export function isAllowedRedirectUri(value) {
  const url = parseUrl(value);

  if (!url || url.hash || value.includes("#")) {
    return false;
  }

  return url.protocol === "https:" || isLoopbackRedirect(url);
}

// Exact match, except that loopback redirects match on any port
// (RFC 8252 section 7.3); Claude Code picks a free port per sign-in.
export function redirectUriMatches(registered, requested) {
  if (registered === requested) {
    return true;
  }

  const expected = parseUrl(registered);
  const actual = parseUrl(requested);

  if (!expected || !actual || !isLoopbackRedirect(expected)) {
    return false;
  }

  return (
    isLoopbackRedirect(actual) &&
    expected.hostname === actual.hostname &&
    expected.pathname === actual.pathname &&
    expected.search === actual.search
  );
}

export function findRedirectUri(registeredUris, requested) {
  return registeredUris.some((registered) =>
    redirectUriMatches(registered, requested),
  );
}

// "tasks:read tasks:write" -> ["tasks:read", "tasks:write"]. No scope means
// all of them. offline_access is dropped: every grant gets a refresh token.
export function parseScope(value) {
  const requested = (value ?? "")
    .split(" ")
    .filter((scope) => scope && scope !== OAUTH_OFFLINE_ACCESS_SCOPE);

  if (requested.length === 0) {
    return [...OAUTH_SCOPES];
  }

  if (requested.some((scope) => !OAUTH_SCOPES.includes(scope))) {
    return null;
  }

  return OAUTH_SCOPES.filter((scope) => requested.includes(scope));
}

export function formatScope(scopes) {
  return scopes.join(" ");
}

export function createCodeChallenge(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}

// PKCE with S256 only (RFC 7636 section 4.6).
export function verifyCodeVerifier(verifier, challenge) {
  if (
    typeof verifier !== "string" ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
  ) {
    return false;
  }

  const expected = Buffer.from(challenge);
  const actual = Buffer.from(createCodeChallenge(verifier));

  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function sameResource(first, second) {
  const normalize = (value) => String(value).replace(/\/+$/, "");

  return normalize(first) === normalize(second);
}

export function buildRedirect(redirectUri, params) {
  const url = new URL(redirectUri);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, value);
    }
  }

  return url.toString();
}
