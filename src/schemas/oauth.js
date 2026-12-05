import { z } from "zod";
import {
  OAUTH_GRANT_TYPES,
  OAUTH_MAX_REDIRECT_URIS,
} from "../constants/oauth.js";
import { isAllowedRedirectUri } from "../lib/oauth.js";

// RFC 7591 client metadata. Only public clients (no secret) that use the
// authorization code flow with refresh tokens are accepted.
export const registerClientSchema = z.object({
  redirect_uris: z
    .array(
      z.string().refine(isAllowedRedirectUri, {
        message: "Redirect URIs must be https, or http on a loopback address",
      }),
    )
    .min(1)
    .max(OAUTH_MAX_REDIRECT_URIS),
  client_name: z.string().trim().min(1).max(100).optional(),
  token_endpoint_auth_method: z
    .literal("none", {
      error:
        "Only public clients (token_endpoint_auth_method none) are supported",
    })
    .default("none"),
  grant_types: z
    .array(z.enum(OAUTH_GRANT_TYPES))
    .min(1)
    .default(OAUTH_GRANT_TYPES),
  response_types: z.array(z.literal("code")).min(1).default(["code"]),
});

export const consentRequestQuery = z.object({
  request: z.string().min(1).max(4096),
});

export const consentDecisionSchema = z.strictObject({
  request: z.string().min(1).max(4096),
  approve: z.boolean(),
});

export const connectionIdParams = z.object({ id: z.uuid() });
