import { z } from "zod";
import {
  ACCESS_TOKEN_EXPIRY_DAYS,
  ACCESS_TOKEN_SCOPES,
  DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS,
} from "../constants/personalAccessTokens.js";

export const accessTokenIdParams = z.object({ id: z.uuid() });

export const createAccessTokenSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  scopes: z
    .array(z.enum(ACCESS_TOKEN_SCOPES))
    .min(1)
    .max(ACCESS_TOKEN_SCOPES.length)
    .refine((scopes) => new Set(scopes).size === scopes.length, {
      message: "Scopes must be unique",
    }),
  expiresInDays: z
    .literal(ACCESS_TOKEN_EXPIRY_DAYS)
    .nullable()
    .default(DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS)
    .describe(
      `Days until the token stops working (default ${DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS}); null means it never expires`,
    ),
});
