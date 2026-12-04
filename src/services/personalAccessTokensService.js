import { and, count, desc, eq, gt, isNull, or } from "drizzle-orm";
import {
  ACCESS_TOKEN_LAST_USED_INTERVAL_MS,
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_VISIBLE_CHARACTERS,
  MAX_ACTIVE_ACCESS_TOKENS,
} from "../constants/personalAccessTokens.js";
import { DAY_IN_MS } from "../constants/time.js";
import { personalAccessTokens, users } from "../db/schema/index.js";
import { notFoundError, tokenLimitReachedError } from "../lib/httpError.js";
import { generateOpaqueToken, hashToken } from "../lib/tokens.js";

const table = personalAccessTokens;

function notExpired(now) {
  return or(isNull(table.expiresAt), gt(table.expiresAt, now));
}

function activeTokensOf(userId, now) {
  return and(
    eq(table.userId, userId),
    isNull(table.revokedAt),
    notExpired(now),
  );
}

function toAccessToken(row) {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
  };
}

export function isPersonalAccessToken(token) {
  return token.startsWith(ACCESS_TOKEN_PREFIX);
}

export function generatePersonalAccessToken() {
  const token = `${ACCESS_TOKEN_PREFIX}${generateOpaqueToken()}`;

  return {
    token,
    prefix: token.slice(
      0,
      ACCESS_TOKEN_PREFIX.length + ACCESS_TOKEN_VISIBLE_CHARACTERS,
    ),
  };
}

export async function listAccessTokens(db, { userId, now = new Date() }) {
  const rows = await db
    .select()
    .from(table)
    .where(activeTokensOf(userId, now))
    .orderBy(desc(table.createdAt), desc(table.id));

  return rows.map(toAccessToken);
}

export async function createAccessToken(
  db,
  { userId, name, scopes, expiresInDays, now = new Date() },
) {
  return db.transaction(async (tx) => {
    // Lock the user row so two requests cannot both pass the limit check.
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");

    const [{ active }] = await tx
      .select({ active: count() })
      .from(table)
      .where(activeTokensOf(userId, now));

    if (active >= MAX_ACTIVE_ACCESS_TOKENS) {
      throw tokenLimitReachedError(MAX_ACTIVE_ACCESS_TOKENS);
    }

    const { token, prefix } = generatePersonalAccessToken();
    const [row] = await tx
      .insert(table)
      .values({
        userId,
        name,
        scopes: [...new Set(scopes)],
        tokenHash: hashToken(token),
        prefix,
        createdAt: now,
        expiresAt: expiresInDays
          ? new Date(now.getTime() + expiresInDays * DAY_IN_MS)
          : null,
      })
      .returning();

    return { ...toAccessToken(row), token };
  });
}

export async function revokeAccessToken(
  db,
  { userId, tokenId, now = new Date() },
) {
  const [revoked] = await db
    .update(table)
    .set({ revokedAt: now })
    .where(and(eq(table.id, tokenId), activeTokensOf(userId, now)))
    .returning({ id: table.id });

  if (!revoked) {
    throw notFoundError("Access token not found");
  }
}

// Returns the owner and scopes of a usable token, or null. Never logs or
// stores the token itself; only its hash reaches the database.
export async function findUsableAccessToken(db, token, { now = new Date() }) {
  const [row] = await db
    .select({
      id: table.id,
      userId: table.userId,
      scopes: table.scopes,
      lastUsedAt: table.lastUsedAt,
    })
    .from(table)
    .where(
      and(
        eq(table.tokenHash, hashToken(token)),
        isNull(table.revokedAt),
        notExpired(now),
      ),
    );

  if (!row) {
    return null;
  }

  const lastUsed = row.lastUsedAt?.getTime() ?? 0;

  if (now.getTime() - lastUsed >= ACCESS_TOKEN_LAST_USED_INTERVAL_MS) {
    await db.update(table).set({ lastUsedAt: now }).where(eq(table.id, row.id));
  }

  return { id: row.id, userId: row.userId, scopes: row.scopes };
}
