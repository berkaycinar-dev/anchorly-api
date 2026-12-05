import { Router } from "express";
import { createApiClient, createStatelessMcpHandler } from "anchorly-mcp";
import { OAUTH_SCOPES } from "../constants/oauth.js";
import { createRequireMcpToken } from "../middleware/requireMcpToken.js";

export const PROTECTED_RESOURCE_METADATA_PATH =
  "/.well-known/oauth-protected-resource";

export function buildProtectedResourceMetadata({ issuer, resource }) {
  return {
    resource,
    authorization_servers: [issuer],
    scopes_supported: OAUTH_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "Anchorly",
    resource_documentation: "https://github.com/berkaycinar-dev/anchorly-mcp",
  };
}

function resolveUrl(value) {
  return typeof value === "function" ? value() : value;
}

// Remote MCP at /mcp for Claude's custom connectors (web, desktop, mobile).
// The tools come from the anchorly-mcp package, the same ones its stdio
// server offers. They call this API's own REST endpoints over loopback with
// the caller's OAuth token, so validation, scopes, rate limits and
// last-write-wins work exactly as for every other client.
export function createMcpRouter({
  db,
  oauth,
  internalApiUrl,
  logger = console,
  fetch: fetchImpl = globalThis.fetch,
}) {
  if (!internalApiUrl) {
    throw new Error(
      "createMcpRouter needs internalApiUrl, the address this API answers on locally",
    );
  }

  const router = Router();
  const metadata = buildProtectedResourceMetadata(oauth);
  const metadataPath = `${PROTECTED_RESOURCE_METADATA_PATH}/mcp`;
  const handleMcpRequest = createStatelessMcpHandler({
    getApi: (request) =>
      createApiClient({
        apiUrl: resolveUrl(internalApiUrl),
        token: request.mcpAuth.token,
        fetch: fetchImpl,
        remote: true,
      }),
    logger: {
      error: (message, error) => logger.error({ err: error }, message),
    },
  });

  // RFC 9728; clients try the path-suffixed form first.
  for (const path of [metadataPath, PROTECTED_RESOURCE_METADATA_PATH]) {
    router.get(path, (request, response) => {
      response.json(metadata);
    });
  }

  router.all(
    "/mcp",
    createRequireMcpToken({
      db,
      resource: oauth.resource,
      resourceMetadataUrl: `${oauth.issuer}${metadataPath}`,
    }),
    (request, response) => handleMcpRequest(request, response, request.body),
  );

  return router;
}
