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
import { ACCESS_TOKEN_SCOPES } from "../../constants/personalAccessTokens.js";
import { createdAt, sqlList } from "./helpers.js";
import { users } from "./users.js";

export const personalAccessTokens = pgTable(
  "personal_access_tokens",
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text().notNull(),
    tokenHash: text().notNull(),
    prefix: text().notNull(),
    scopes: text().array().notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    unique("personal_access_tokens_token_hash_unique").on(table.tokenHash),
    index("personal_access_tokens_user_id_idx").on(table.userId),
    check(
      "personal_access_tokens_scopes_check",
      sql`cardinality(${table.scopes}) > 0 and ${table.scopes} <@ array[${sqlList(ACCESS_TOKEN_SCOPES)}]::text[]`,
    ),
  ],
);
