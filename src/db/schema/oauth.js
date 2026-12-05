import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { OAUTH_SCOPES } from "../../constants/oauth.js";
import { createdAt, sqlList } from "./helpers.js";
import { users } from "./users.js";

function scopesCheck(name, column) {
  return check(
    name,
    sql`cardinality(${column}) > 0 and ${column} <@ array[${sqlList(OAUTH_SCOPES)}]::text[]`,
  );
}

// Clients that registered themselves (RFC 7591). Clients identified by a
// metadata document URL are not stored.
export const oauthClients = pgTable("oauth_clients", {
  id: uuid().primaryKey().defaultRandom(),
  clientName: text(),
  redirectUris: text().array().notNull(),
  createdAt: createdAt(),
});

export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text().notNull(),
    clientName: text().notNull(),
    redirectHost: text().notNull(),
    resource: text().notNull(),
    scopes: text().array().notNull(),
    accessTokenHash: text().notNull(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }).notNull(),
    refreshTokenHash: text().notNull(),
    previousRefreshTokenHash: text(),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }).notNull(),
    rotatedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    unique("oauth_grants_access_token_hash_unique").on(table.accessTokenHash),
    unique("oauth_grants_refresh_token_hash_unique").on(table.refreshTokenHash),
    unique("oauth_grants_previous_refresh_token_hash_unique").on(
      table.previousRefreshTokenHash,
    ),
    index("oauth_grants_user_id_idx").on(table.userId),
    scopesCheck("oauth_grants_scopes_check", table.scopes),
  ],
);

export const oauthAuthorizationCodes = pgTable(
  "oauth_authorization_codes",
  {
    codeHash: text().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text().notNull(),
    clientName: text().notNull(),
    redirectUri: text().notNull(),
    codeChallenge: text().notNull(),
    resource: text().notNull(),
    scopes: text().array().notNull(),
    grantId: uuid().references(() => oauthGrants.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    index("oauth_authorization_codes_user_id_idx").on(table.userId),
    scopesCheck("oauth_authorization_codes_scopes_check", table.scopes),
  ],
);
