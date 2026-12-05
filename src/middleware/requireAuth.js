import { and, eq, gt, isNull } from "drizzle-orm";
import { sessions } from "../db/schema/index.js";
import { unauthorizedError } from "../lib/httpError.js";
import { verifyAccessToken } from "../lib/tokens.js";
import {
  findUsableOAuthToken,
  isOAuthAccessToken,
} from "../services/oauthService.js";
import {
  findUsableAccessToken,
  isPersonalAccessToken,
} from "../services/personalAccessTokensService.js";

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i;

function readBearerToken(request) {
  const match = BEARER_PATTERN.exec(request.get("authorization") ?? "");

  return match?.[1] ?? null;
}

function runMiddleware(middleware, request, response) {
  return new Promise((resolve, reject) => {
    middleware(request, response, (error) =>
      error ? reject(error) : resolve(),
    );
  });
}

function passThrough(request, response, next) {
  next();
}

export function createRequireAuth({
  db,
  auth,
  accessTokenLimiter = passThrough,
}) {
  async function authenticateWithAccessToken(request, response, token) {
    // Counts failed attempts per IP; a request that authenticates is not
    // counted (see the accessTokenAuth limiter).
    await runMiddleware(accessTokenLimiter, request, response);

    const accessToken = await findUsableAccessToken(db, token, {
      now: new Date(),
    });

    if (!accessToken) {
      throw unauthorizedError();
    }

    request.user = {
      id: accessToken.userId,
      sessionId: null,
      accessTokenId: accessToken.id,
      scopes: accessToken.scopes,
    };
  }

  // OAuth access tokens (remote MCP clients) carry the same scopes as
  // personal access tokens, so requireAccess treats them the same way.
  async function authenticateWithOAuthToken(request, response, token) {
    await runMiddleware(accessTokenLimiter, request, response);

    const grant = await findUsableOAuthToken(db, token, { now: new Date() });

    if (!grant) {
      throw unauthorizedError();
    }

    request.user = {
      id: grant.userId,
      sessionId: null,
      accessTokenId: grant.id,
      scopes: grant.scopes,
    };
  }

  async function authenticateWithSession(request, token) {
    const claims = await verifyAccessToken(token, { secret: auth.jwtSecret });

    if (!claims) {
      throw unauthorizedError();
    }

    const [session] = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, claims.sessionId),
          eq(sessions.userId, claims.userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      );

    if (!session) {
      throw unauthorizedError();
    }

    request.user = { id: claims.userId, sessionId: claims.sessionId };
  }

  return async function requireAuth(request, response, next) {
    const token = readBearerToken(request);

    if (!token) {
      throw unauthorizedError();
    }

    if (isPersonalAccessToken(token)) {
      await authenticateWithAccessToken(request, response, token);
    } else if (isOAuthAccessToken(token)) {
      await authenticateWithOAuthToken(request, response, token);
    } else {
      await authenticateWithSession(request, token);
    }

    next();
  };
}
