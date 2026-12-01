import { sql } from "drizzle-orm";
import { check, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { PROJECT_COLORS } from "../../constants/projects.js";
import { createdAt, deletedAt, sqlList, updatedAt } from "./helpers.js";
import { users } from "./users.js";

export const projects = pgTable(
  "projects",
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    id: uuid().notNull(),
    name: text().notNull(),
    color: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    check(
      "projects_color_check",
      sql`${table.color} in (${sqlList(PROJECT_COLORS)})`,
    ),
  ],
);
