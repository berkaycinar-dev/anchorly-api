import {
  isOAuthAccessToken,
  findUsableOAuthToken,
} from "../services/oauthService.js";
import { sameResource } from "../lib/oauth.js";

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i;

// Protects /mcp as an OAuth 2.1 resource (RFC 6750, RFC 9728): only an
// OAuth access token issued for this resource gets through. Anything else
// gets 401 with a pointer to the protected resource metadata, which is what
// makes Claude start its sign-in.
export function createRequireMcpToken({ db, resource, resourceMetadataUrl }) {
  function reject(response, description) {
    const parts = description
      ? [`error="invalid_token"`, `error_description="${description}"`]
      : [];

    parts.push(`resource_metadata="${resourceMetadataUrl}"`);
    response
      .status(401)
      .set("WWW-Authenticate", `Bearer ${parts.join(", ")}`)
      .json(
        description
          ? { error: "invalid_token", error_description: description }
          : { error: "unauthorized", error_description: "Sign in required" },
      );
  }

  return async function requireMcpToken(request, response, next) {
    const header = request.get("authorization");

    if (!header) {
      reject(response, null);
      return;
    }

    const token = BEARER_PATTERN.exec(header)?.[1];

    if (!token || !isOAuthAccessToken(token)) {
      reject(response, "An OAuth access token is required");
      return;
    }

    const grant = await findUsableOAuthToken(db, token, { now: new Date() });

    if (!grant || !sameResource(grant.resource, resource)) {
      reject(
        response,
        "The access token is invalid, expired or not for this resource",
      );
      return;
    }

    request.mcpAuth = { token, userId: grant.userId, scopes: grant.scopes };
    next();
  };
}
