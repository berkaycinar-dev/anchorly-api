import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { SignJWT, jwtVerify } from "jose";
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_ACCESS_TOKEN_TTL_MS,
  OAUTH_CODE_PREFIX,
  OAUTH_CODE_TTL_MS,
  OAUTH_LAST_USED_INTERVAL_MS,
  OAUTH_REFRESH_REUSE_GRACE_MS,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_TTL_MS,
  OAUTH_REQUEST_TTL_SECONDS,
  OAUTH_SCOPES,
} from "../constants/oauth.js";
import { oauthAuthorizationCodes, oauthGrants } from "../db/schema/index.js";
import { notFoundError } from "../lib/httpError.js";
import {
  OAuthError,
  formatScope,
  sameResource,
  verifyCodeVerifier,
} from "../lib/oauth.js";
import { generateOpaqueToken, hashToken } from "../lib/tokens.js";

const REQUEST_AUDIENCE = "anchorly-oauth-request";
const REQUEST_ALGORITHM = "HS256";
const encoder = new TextEncoder();

function invalidGrant(description) {
  return new OAuthError("invalid_grant", description);
}

export function isOAuthAccessToken(token) {
  return token.startsWith(OAUTH_ACCESS_TOKEN_PREFIX);
}

// The authorization request travels to the consent page and back as a
// signed, short-lived JWT, so nothing is stored until the user approves.
export function signAuthorizationRequest(
  details,
  { secret, issuer, now = new Date() },
) {
  const issuedAt = Math.floor(now.getTime() / 1000);

  return new SignJWT({ req: details })
    .setProtectedHeader({ alg: REQUEST_ALGORITHM, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience(REQUEST_AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + OAUTH_REQUEST_TTL_SECONDS)
    .sign(encoder.encode(secret));
}

export async function readAuthorizationRequest(
  token,
  { secret, issuer, now = new Date() },
) {
  try {
    const { payload } = await jwtVerify(token, encoder.encode(secret), {
      algorithms: [REQUEST_ALGORITHM],
      issuer,
      audience: REQUEST_AUDIENCE,
      currentDate: now,
    });

    return payload.req && typeof payload.req === "object" ? payload.req : null;
  } catch {
    return null;
  }
}

export async function createAuthorizationCode(
  db,
  { userId, request, now = new Date() },
) {
  const code = `${OAUTH_CODE_PREFIX}${generateOpaqueToken()}`;

  await db.insert(oauthAuthorizationCodes).values({
    codeHash: hashToken(code),
    userId,
    clientId: request.clientId,
    clientName: request.clientName,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    resource: request.resource,
    scopes: request.scopes,
    createdAt: now,
    expiresAt: new Date(now.getTime() + OAUTH_CODE_TTL_MS),
  });

  return code;
}

function newTokens(now) {
  const accessToken = `${OAUTH_ACCESS_TOKEN_PREFIX}${generateOpaqueToken()}`;
  const refreshToken = `${OAUTH_REFRESH_TOKEN_PREFIX}${generateOpaqueToken()}`;

  return {
    accessToken,
    refreshToken,
    columns: {
      accessTokenHash: hashToken(accessToken),
      accessTokenExpiresAt: new Date(now.getTime() + OAUTH_ACCESS_TOKEN_TTL_MS),
      refreshTokenHash: hashToken(refreshToken),
      refreshTokenExpiresAt: new Date(
        now.getTime() + OAUTH_REFRESH_TOKEN_TTL_MS,
      ),
    },
  };
}

function tokenResponse({ accessToken, refreshToken }, scopes) {
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(OAUTH_ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: refreshToken,
    scope: formatScope(scopes),
  };
}

export async function exchangeAuthorizationCode(
  db,
  { code, clientId, redirectUri, codeVerifier, resource, now = new Date() },
) {
  if (!code || !redirectUri || !codeVerifier) {
    throw new OAuthError(
      "invalid_request",
      "code, redirect_uri and code_verifier are required",
    );
  }

  const codeHash = hashToken(code);

  // Failures are returned, not thrown, so the transaction still commits:
  // the code stays used and a revoked grant stays revoked.
  const result = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(oauthAuthorizationCodes)
      .set({ usedAt: now })
      .where(
        and(
          eq(oauthAuthorizationCodes.codeHash, codeHash),
          isNull(oauthAuthorizationCodes.usedAt),
          gt(oauthAuthorizationCodes.expiresAt, now),
        ),
      )
      .returning();

    if (!claimed) {
      // A code used twice may have leaked: end what the first use started.
      const [used] = await tx
        .select({ grantId: oauthAuthorizationCodes.grantId })
        .from(oauthAuthorizationCodes)
        .where(eq(oauthAuthorizationCodes.codeHash, codeHash));

      if (used?.grantId) {
        await tx
          .update(oauthGrants)
          .set({ revokedAt: now })
          .where(
            and(
              eq(oauthGrants.id, used.grantId),
              isNull(oauthGrants.revokedAt),
            ),
          );
      }

      return {
        error: invalidGrant("The authorization code is invalid or expired"),
      };
    }

    if (
      claimed.clientId !== clientId ||
      claimed.redirectUri !== redirectUri ||
      !verifyCodeVerifier(codeVerifier, claimed.codeChallenge)
    ) {
      return {
        error: invalidGrant(
          "The authorization code does not match this request",
        ),
      };
    }

    if (resource && !sameResource(resource, claimed.resource)) {
      return {
        error: new OAuthError(
          "invalid_target",
          "The resource does not match the authorization",
        ),
      };
    }

    const tokens = newTokens(now);
    const [grant] = await tx
      .insert(oauthGrants)
      .values({
        userId: claimed.userId,
        clientId: claimed.clientId,
        clientName: claimed.clientName,
        redirectHost: new URL(claimed.redirectUri).host,
        resource: claimed.resource,
        scopes: claimed.scopes,
        createdAt: now,
        lastUsedAt: now,
        ...tokens.columns,
      })
      .returning({ id: oauthGrants.id });

    await tx
      .update(oauthAuthorizationCodes)
      .set({ grantId: grant.id })
      .where(eq(oauthAuthorizationCodes.codeHash, codeHash));

    return { tokens: tokenResponse(tokens, claimed.scopes) };
  });

  if (result.error) {
    throw result.error;
  }

  return result.tokens;
}

export async function refreshGrant(
  db,
  { refreshToken, clientId, scope, resource, now = new Date() },
) {
  if (!refreshToken) {
    throw new OAuthError("invalid_request", "refresh_token is required");
  }

  const tokenHash = hashToken(refreshToken);

  const result = await db.transaction(async (tx) => {
    const [grant] = await tx
      .select()
      .from(oauthGrants)
      .where(
        and(
          or(
            eq(oauthGrants.refreshTokenHash, tokenHash),
            eq(oauthGrants.previousRefreshTokenHash, tokenHash),
          ),
          isNull(oauthGrants.revokedAt),
        ),
      )
      .for("update");

    if (
      !grant ||
      grant.clientId !== clientId ||
      grant.refreshTokenExpiresAt <= now
    ) {
      throw invalidGrant("The refresh token is invalid, expired or revoked");
    }

    const isPrevious = grant.refreshTokenHash !== tokenHash;

    if (
      isPrevious &&
      now.getTime() - (grant.rotatedAt?.getTime() ?? 0) >
        OAUTH_REFRESH_REUSE_GRACE_MS
    ) {
      // An old refresh token came back: someone else may hold a copy.
      await tx
        .update(oauthGrants)
        .set({ revokedAt: now })
        .where(eq(oauthGrants.id, grant.id));

      return {
        error: invalidGrant("The refresh token is invalid, expired or revoked"),
      };
    }

    if (scope !== undefined) {
      const requested = scope.split(" ").filter(Boolean);

      if (
        requested.some(
          (item) => item !== "offline_access" && !grant.scopes.includes(item),
        )
      ) {
        throw new OAuthError(
          "invalid_scope",
          "A refresh cannot add scopes to the grant",
        );
      }
    }

    if (resource && !sameResource(resource, grant.resource)) {
      throw new OAuthError(
        "invalid_target",
        "The resource does not match the grant",
      );
    }

    const tokens = newTokens(now);

    await tx
      .update(oauthGrants)
      .set({
        ...tokens.columns,
        previousRefreshTokenHash: grant.refreshTokenHash,
        rotatedAt: now,
        lastUsedAt: now,
      })
      .where(eq(oauthGrants.id, grant.id));

    return { tokens: tokenResponse(tokens, grant.scopes) };
  });

  if (result.error) {
    throw result.error;
  }

  return result.tokens;
}

// RFC 7009: revoking either token ends the whole grant. Unknown tokens are
// not an error.
export async function revokeOAuthToken(
  db,
  { token, clientId, now = new Date() },
) {
  if (!token) {
    return;
  }

  const tokenHash = hashToken(token);

  await db
    .update(oauthGrants)
    .set({ revokedAt: now })
    .where(
      and(
        or(
          eq(oauthGrants.accessTokenHash, tokenHash),
          eq(oauthGrants.refreshTokenHash, tokenHash),
        ),
        eq(oauthGrants.clientId, clientId),
        isNull(oauthGrants.revokedAt),
      ),
    );
}

// Returns the grant behind a usable access token, or null.
export async function findUsableOAuthToken(db, token, { now = new Date() }) {
  const [grant] = await db
    .select({
      id: oauthGrants.id,
      userId: oauthGrants.userId,
      clientId: oauthGrants.clientId,
      resource: oauthGrants.resource,
      scopes: oauthGrants.scopes,
      accessTokenExpiresAt: oauthGrants.accessTokenExpiresAt,
      lastUsedAt: oauthGrants.lastUsedAt,
    })
    .from(oauthGrants)
    .where(
      and(
        eq(oauthGrants.accessTokenHash, hashToken(token)),
        isNull(oauthGrants.revokedAt),
        gt(oauthGrants.accessTokenExpiresAt, now),
      ),
    );

  if (!grant) {
    return null;
  }

  const lastUsed = grant.lastUsedAt?.getTime() ?? 0;

  if (now.getTime() - lastUsed >= OAUTH_LAST_USED_INTERVAL_MS) {
    await db
      .update(oauthGrants)
      .set({ lastUsedAt: now })
      .where(eq(oauthGrants.id, grant.id));
  }

  return {
    id: grant.id,
    userId: grant.userId,
    clientId: grant.clientId,
    resource: grant.resource,
    scopes: grant.scopes.filter((scope) => OAUTH_SCOPES.includes(scope)),
    expiresAt: grant.accessTokenExpiresAt,
  };
}

function activeGrantsOf(userId, now) {
  return and(
    eq(oauthGrants.userId, userId),
    isNull(oauthGrants.revokedAt),
    gt(oauthGrants.refreshTokenExpiresAt, now),
  );
}

export async function listGrants(db, { userId, now = new Date() }) {
  const rows = await db
    .select({
      id: oauthGrants.id,
      clientName: oauthGrants.clientName,
      redirectHost: oauthGrants.redirectHost,
      scopes: oauthGrants.scopes,
      createdAt: oauthGrants.createdAt,
      lastUsedAt: oauthGrants.lastUsedAt,
    })
    .from(oauthGrants)
    .where(activeGrantsOf(userId, now))
    .orderBy(desc(oauthGrants.createdAt), desc(oauthGrants.id));

  return rows;
}

export async function revokeGrant(db, { userId, grantId, now = new Date() }) {
  const [revoked] = await db
    .update(oauthGrants)
    .set({ revokedAt: now })
    .where(and(eq(oauthGrants.id, grantId), activeGrantsOf(userId, now)))
    .returning({ id: oauthGrants.id });

  if (!revoked) {
    throw notFoundError("Connection not found");
  }
}
