import express, { Router } from "express";
import {
  OAUTH_GRANT_TYPES,
  OAUTH_OFFLINE_ACCESS_SCOPE,
  OAUTH_SCOPES,
} from "../constants/oauth.js";
import { HttpError } from "../lib/httpError.js";
import {
  OAuthError,
  buildRedirect,
  findRedirectUri,
  formatScope,
  parseScope,
  sameResource,
} from "../lib/oauth.js";
import { requireSession } from "../middleware/requireAccess.js";
import { validate } from "../middleware/validate.js";
import {
  consentDecisionSchema,
  consentRequestQuery,
  registerClientSchema,
} from "../schemas/oauth.js";
import {
  createMetadataDocumentResolver,
  findClient,
  registerClient,
  requireClient,
} from "../services/oauthClientsService.js";
import {
  createAuthorizationCode,
  exchangeAuthorizationCode,
  readAuthorizationRequest,
  refreshGrant,
  revokeOAuthToken,
  signAuthorizationRequest,
} from "../services/oauthService.js";

export const AUTHORIZATION_SERVER_METADATA_PATH =
  "/.well-known/oauth-authorization-server";

const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_STATE_LENGTH = 1024;

function invalidConsentRequestError() {
  return new HttpError(
    400,
    "INVALID_OAUTH_REQUEST",
    "The connection request is invalid or has expired; start again from the app that asked",
  );
}

export function buildAuthorizationServerMetadata({ issuer, cimdHosts }) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    scopes_supported: [...OAUTH_SCOPES, OAUTH_OFFLINE_ACCESS_SCOPE],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: OAUTH_GRANT_TYPES,
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: cimdHosts.length > 0,
  };
}

// Answers OAuth endpoints in the RFC 6749 error format and never lets token
// responses be cached.
function oauthHandler(handler) {
  return async (request, response, next) => {
    response.set({ "Cache-Control": "no-store", Pragma: "no-cache" });

    try {
      await handler(request, response);
    } catch (error) {
      if (error instanceof OAuthError) {
        response.status(error.status).json(error.toJSON());
        return;
      }

      next(error);
    }
  };
}

// Public clients send client_id in the body; accept HTTP Basic with an
// empty secret as well.
function readClientId(request) {
  const header = request.get("authorization") ?? "";
  const match = /^Basic (.+)$/i.exec(header);

  if (match) {
    const decoded = Buffer.from(match[1], "base64").toString("utf8");
    const separator = decoded.indexOf(":");

    return decodeURIComponent(
      separator === -1 ? decoded : decoded.slice(0, separator),
    );
  }

  return typeof request.body?.client_id === "string"
    ? request.body.client_id
    : null;
}

function readString(source, name) {
  const value = source?.[name];

  return typeof value === "string" ? value : undefined;
}

export function createOAuthRouter({
  db,
  auth,
  oauth,
  appUrl,
  requireAuth,
  limiters,
  fetch: fetchImpl = globalThis.fetch,
  now = () => new Date(),
}) {
  const router = Router();
  const metadata = buildAuthorizationServerMetadata(oauth);
  const resolveMetadataDocument = createMetadataDocumentResolver({
    fetch: fetchImpl,
  });
  const clientOptions = {
    cimdHosts: oauth.cimdHosts,
    resolveMetadataDocument,
  };
  const formBody = express.urlencoded({ extended: false, limit: "10kb" });
  const signingOptions = () => ({
    secret: auth.jwtSecret,
    issuer: oauth.issuer,
    now: now(),
  });

  function consentPage(params) {
    return buildRedirect(`${appUrl}/oauth/consent`, params);
  }

  router.get(AUTHORIZATION_SERVER_METADATA_PATH, (request, response) => {
    response.json(metadata);
  });

  router.post(
    "/oauth/register",
    limiters.oauthRegister,
    oauthHandler(async (request, response) => {
      const result = registerClientSchema.safeParse(request.body ?? {});

      if (!result.success) {
        const issue = result.error.issues[0];

        throw new OAuthError(
          issue.path[0] === "redirect_uris"
            ? "invalid_redirect_uri"
            : "invalid_client_metadata",
          `${issue.path.join(".") || "body"}: ${issue.message}`,
        );
      }

      const metadataInput = result.data;

      if (!metadataInput.grant_types.includes("authorization_code")) {
        throw new OAuthError(
          "invalid_client_metadata",
          "grant_types must include authorization_code",
        );
      }

      const client = await registerClient(db, {
        clientName: metadataInput.client_name,
        redirectUris: metadataInput.redirect_uris,
      });

      response.status(201).json({
        client_id: client.clientId,
        client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
        ...(client.clientName && { client_name: client.clientName }),
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: metadataInput.grant_types,
        response_types: ["code"],
      });
    }),
  );

  router.get("/oauth/authorize", async (request, response) => {
    const query = request.query;
    const clientId = readString(query, "client_id");
    const redirectUri = readString(query, "redirect_uri");
    const client = await findClient(db, clientId, clientOptions);

    // Without a known client and one of its redirect URIs there is nowhere
    // safe to send an error, so the app shows it.
    if (!client) {
      response.redirect(303, consentPage({ error: "invalid_client" }));
      return;
    }

    if (!redirectUri || !findRedirectUri(client.redirectUris, redirectUri)) {
      response.redirect(303, consentPage({ error: "invalid_redirect_uri" }));
      return;
    }

    const state = readString(query, "state");

    function fail(error, description) {
      response.redirect(
        303,
        buildRedirect(redirectUri, {
          error,
          error_description: description,
          state,
          iss: oauth.issuer,
        }),
      );
    }

    if (readString(query, "response_type") !== "code") {
      fail("unsupported_response_type", "Only response_type=code is supported");
      return;
    }

    const codeChallenge = readString(query, "code_challenge");

    if (
      readString(query, "code_challenge_method") !== "S256" ||
      !codeChallenge ||
      !CODE_CHALLENGE_PATTERN.test(codeChallenge)
    ) {
      fail(
        "invalid_request",
        "PKCE with code_challenge_method=S256 is required",
      );
      return;
    }

    if (state !== undefined && state.length > MAX_STATE_LENGTH) {
      fail("invalid_request", "state is too long");
      return;
    }

    const scopes = parseScope(readString(query, "scope"));

    if (!scopes) {
      fail("invalid_scope", `Supported scopes: ${formatScope(OAUTH_SCOPES)}`);
      return;
    }

    const resource = readString(query, "resource");

    if (resource !== undefined && !sameResource(resource, oauth.resource)) {
      fail("invalid_target", "Unknown resource");
      return;
    }

    const signed = await signAuthorizationRequest(
      {
        clientId: client.clientId,
        clientName: client.clientName ?? new URL(redirectUri).host,
        redirectUri,
        codeChallenge,
        scopes,
        resource: oauth.resource,
        state: state ?? null,
      },
      signingOptions(),
    );

    response.redirect(303, consentPage({ request: signed }));
  });

  router.get(
    "/oauth/consent",
    validate({ query: consentRequestQuery }),
    async (request, response) => {
      const details = await readAuthorizationRequest(
        request.validated.query.request,
        signingOptions(),
      );

      if (!details) {
        throw invalidConsentRequestError();
      }

      response.set("Cache-Control", "no-store").json({
        clientName: details.clientName,
        redirectHost: new URL(details.redirectUri).host,
        scopes: details.scopes,
      });
    },
  );

  router.post(
    "/oauth/consent",
    requireAuth,
    requireSession,
    validate({ body: consentDecisionSchema }),
    async (request, response) => {
      const { request: signed, approve } = request.validated.body;
      const details = await readAuthorizationRequest(signed, signingOptions());

      if (!details) {
        throw invalidConsentRequestError();
      }

      const result = approve
        ? {
            code: await createAuthorizationCode(db, {
              userId: request.user.id,
              request: details,
              now: now(),
            }),
          }
        : {
            error: "access_denied",
            error_description: "The user denied the request",
          };

      response.set("Cache-Control", "no-store").json({
        redirectTo: buildRedirect(details.redirectUri, {
          ...result,
          state: details.state,
          iss: oauth.issuer,
        }),
      });
    },
  );

  router.post(
    "/oauth/token",
    limiters.oauthToken,
    formBody,
    oauthHandler(async (request, response) => {
      const body = request.body ?? {};
      const grantType = readString(body, "grant_type");
      const clientId = readClientId(request);

      if (!grantType) {
        throw new OAuthError("invalid_request", "grant_type is required");
      }

      if (!OAUTH_GRANT_TYPES.includes(grantType)) {
        throw new OAuthError(
          "unsupported_grant_type",
          "Supported grant types: authorization_code, refresh_token",
        );
      }

      await requireClient(db, clientId, clientOptions);

      const tokens =
        grantType === "authorization_code"
          ? await exchangeAuthorizationCode(db, {
              code: readString(body, "code"),
              clientId,
              redirectUri: readString(body, "redirect_uri"),
              codeVerifier: readString(body, "code_verifier"),
              resource: readString(body, "resource"),
              now: now(),
            })
          : await refreshGrant(db, {
              refreshToken: readString(body, "refresh_token"),
              clientId,
              scope: readString(body, "scope"),
              resource: readString(body, "resource"),
              now: now(),
            });

      response.json(tokens);
    }),
  );

  router.post(
    "/oauth/revoke",
    limiters.oauthToken,
    formBody,
    oauthHandler(async (request, response) => {
      const clientId = readClientId(request);

      if (!clientId) {
        throw new OAuthError("invalid_request", "client_id is required");
      }

      await revokeOAuthToken(db, {
        token: readString(request.body, "token"),
        clientId,
        now: now(),
      });

      response.status(200).end();
    }),
  );

  return router;
}
