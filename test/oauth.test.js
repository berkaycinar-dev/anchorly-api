import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OAUTH_SCOPES } from "../src/constants/oauth.js";
import { oauthGrants } from "../src/db/schema/index.js";
import { createCodeChallenge } from "../src/lib/oauth.js";
import { signedInAs } from "./helpers/auth.js";
import { TEST_APP_URL, createTestApp } from "./helpers/app.js";
import { useTestDatabase } from "./helpers/database.js";

const ISSUER = "https://api.anchorly.example";
const RESOURCE = `${ISSUER}/mcp`;
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CIMD_CLIENT_ID = "https://claude.ai/oauth/test-client-metadata";
const OAUTH = { issuer: ISSUER, resource: RESOURCE, cimdHosts: ["claude.ai"] };
const MINUTE_IN_MS = 60 * 1000;

function newVerifier() {
  return randomBytes(32).toString("base64url");
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("OAuth for remote MCP clients", () => {
  const testDatabase = useTestDatabase();
  let app;
  let db;
  let session;
  let fetch;

  beforeEach(async () => {
    fetch = vi.fn(async (url) =>
      url === CIMD_CLIENT_ID
        ? jsonResponse({
            client_id: CIMD_CLIENT_ID,
            client_name: "Claude",
            redirect_uris: [CLAUDE_CALLBACK, "http://localhost/callback"],
            token_endpoint_auth_method: "none",
          })
        : jsonResponse({}, 404),
    );
    app = createTestApp({
      database: testDatabase.database,
      oauth: OAUTH,
      internalApiUrl: "http://127.0.0.1:1",
      fetch,
    });
    db = testDatabase.db;
    session = await signedInAs(app, db);
  });

  async function registerClient(body = {}) {
    const response = await request(app)
      .post("/oauth/register")
      .send({
        client_name: "Claude",
        redirect_uris: [CLAUDE_CALLBACK],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        ...body,
      });

    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.client_id;
  }

  function authorize(params) {
    return request(app).get("/oauth/authorize").query(params);
  }

  function authorizeParams(clientId, verifier, overrides = {}) {
    return {
      response_type: "code",
      client_id: clientId,
      redirect_uri: CLAUDE_CALLBACK,
      code_challenge: createCodeChallenge(verifier),
      code_challenge_method: "S256",
      state: "state-123",
      scope: "tasks:read tasks:write offline_access",
      resource: RESOURCE,
      ...overrides,
    };
  }

  function readRedirect(response) {
    expect(response.status).toBe(303);
    return new URL(response.headers.location);
  }

  async function startAuthorization(clientId, verifier, overrides) {
    const location = readRedirect(
      await authorize(authorizeParams(clientId, verifier, overrides)),
    );

    expect(`${location.origin}${location.pathname}`).toBe(
      `${TEST_APP_URL}/oauth/consent`,
    );
    return location.searchParams.get("request");
  }

  async function approve(signedRequest, approved = true) {
    const response = await session
      .post("/oauth/consent")
      .send({ request: signedRequest, approve: approved });

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return new URL(response.body.redirectTo);
  }

  function token(form) {
    return request(app).post("/oauth/token").type("form").send(form);
  }

  async function connect({ clientId, scope } = {}) {
    const id = clientId ?? (await registerClient());
    const verifier = newVerifier();
    const signed = await startAuthorization(
      id,
      verifier,
      scope ? { scope } : {},
    );
    const redirect = await approve(signed);
    const response = await token({
      grant_type: "authorization_code",
      code: redirect.searchParams.get("code"),
      redirect_uri: CLAUDE_CALLBACK,
      client_id: id,
      code_verifier: verifier,
      resource: RESOURCE,
    });

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return { clientId: id, tokens: response.body };
  }

  function withBearer(value) {
    return request.agent(app).set("Authorization", `Bearer ${value}`);
  }

  describe("discovery and registration", () => {
    it("serves authorization server metadata", async () => {
      const response = await request(app).get(
        "/.well-known/oauth-authorization-server",
      );

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/oauth/authorize`,
        token_endpoint: `${ISSUER}/oauth/token`,
        registration_endpoint: `${ISSUER}/oauth/register`,
        revocation_endpoint: `${ISSUER}/oauth/revoke`,
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
      });
      expect(response.body.scopes_supported).toEqual([
        ...OAUTH_SCOPES,
        "offline_access",
      ]);
    });

    it("is not mounted when OAuth is not configured", async () => {
      const plain = createTestApp({ database: testDatabase.database });

      expect(
        (await request(plain).get("/.well-known/oauth-authorization-server"))
          .status,
      ).toBe(404);
      expect((await request(plain).get("/oauth/authorize")).status).toBe(404);
    });

    it("registers a public client", async () => {
      const response = await request(app)
        .post("/oauth/register")
        .send({ client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK] });

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        client_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        client_name: "Claude",
        redirect_uris: [CLAUDE_CALLBACK],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      });
      expect(response.body.client_secret).toBeUndefined();
    });

    it.each([
      [
        { redirect_uris: ["http://evil.example/callback"] },
        "invalid_redirect_uri",
      ],
      [{ redirect_uris: [] }, "invalid_redirect_uri"],
      [
        {
          redirect_uris: [CLAUDE_CALLBACK],
          token_endpoint_auth_method: "client_secret_basic",
        },
        "invalid_client_metadata",
      ],
      [
        { redirect_uris: [CLAUDE_CALLBACK], grant_types: ["refresh_token"] },
        "invalid_client_metadata",
      ],
    ])("refuses client metadata %j", async (body, error) => {
      const response = await request(app).post("/oauth/register").send(body);

      expect(response.status).toBe(400);
      expect(response.body.error).toBe(error);
    });

    it("accepts loopback redirects for native clients", async () => {
      await registerClient({ redirect_uris: ["http://127.0.0.1/callback"] });
    });
  });

  describe("authorization request", () => {
    it("sends unknown clients and redirect URIs to the app's error page", async () => {
      const clientId = await registerClient();
      const verifier = newVerifier();

      const unknown = readRedirect(
        await authorize(
          authorizeParams("2b5c9d1e-1111-4222-8333-444455556666", verifier),
        ),
      );
      const wrongRedirect = readRedirect(
        await authorize(
          authorizeParams(clientId, verifier, {
            redirect_uri: "https://evil.example/callback",
          }),
        ),
      );

      expect(unknown.pathname).toBe("/oauth/consent");
      expect(unknown.searchParams.get("error")).toBe("invalid_client");
      expect(wrongRedirect.searchParams.get("error")).toBe(
        "invalid_redirect_uri",
      );
    });

    it.each([
      [{ code_challenge: undefined }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ scope: "tasks:read admin" }, "invalid_scope"],
      [{ resource: "https://other.example/mcp" }, "invalid_target"],
    ])("returns errors to the client for %j", async (overrides, error) => {
      const clientId = await registerClient();
      const location = readRedirect(
        await authorize(authorizeParams(clientId, newVerifier(), overrides)),
      );

      expect(`${location.origin}${location.pathname}`).toBe(CLAUDE_CALLBACK);
      expect(location.searchParams.get("error")).toBe(error);
      expect(location.searchParams.get("state")).toBe("state-123");
      expect(location.searchParams.get("iss")).toBe(ISSUER);
    });

    it("describes the request for the consent page", async () => {
      const clientId = await registerClient();
      const signed = await startAuthorization(clientId, newVerifier());

      const response = await request(app)
        .get("/oauth/consent")
        .query({ request: signed });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        clientName: "Claude",
        redirectHost: "claude.ai",
        scopes: ["tasks:read", "tasks:write"],
      });
    });

    it("asks for every scope when the client names none", async () => {
      const clientId = await registerClient();
      const signed = await startAuthorization(clientId, newVerifier(), {
        scope: undefined,
      });

      const response = await request(app)
        .get("/oauth/consent")
        .query({ request: signed });

      expect(response.body.scopes).toEqual(OAUTH_SCOPES);
    });

    it("refuses a tampered consent request", async () => {
      const clientId = await registerClient();
      const signed = await startAuthorization(clientId, newVerifier());

      const response = await request(app)
        .get("/oauth/consent")
        .query({ request: `${signed}x` });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_OAUTH_REQUEST");
    });

    it("needs a signed-in session to decide", async () => {
      const clientId = await registerClient();
      const signed = await startAuthorization(clientId, newVerifier());
      const { tokens } = await connect();

      const anonymous = await request(app)
        .post("/oauth/consent")
        .send({ request: signed, approve: true });
      const withOAuthToken = await withBearer(tokens.access_token)
        .post("/oauth/consent")
        .send({ request: signed, approve: true });

      expect(anonymous.status).toBe(401);
      expect(withOAuthToken.status).toBe(403);
      expect(withOAuthToken.body.error.code).toBe("SESSION_REQUIRED");
    });

    it("sends access_denied back when the user declines", async () => {
      const clientId = await registerClient();
      const signed = await startAuthorization(clientId, newVerifier());

      const redirect = await approve(signed, false);

      expect(redirect.searchParams.get("error")).toBe("access_denied");
      expect(redirect.searchParams.get("state")).toBe("state-123");
      expect(redirect.searchParams.get("iss")).toBe(ISSUER);
      expect(redirect.searchParams.get("code")).toBeNull();
    });
  });

  describe("token endpoint", () => {
    it("exchanges a code for tokens once", async () => {
      const clientId = await registerClient();
      const verifier = newVerifier();
      const redirect = await approve(
        await startAuthorization(clientId, verifier),
      );
      const form = {
        grant_type: "authorization_code",
        code: redirect.searchParams.get("code"),
        redirect_uri: CLAUDE_CALLBACK,
        client_id: clientId,
        code_verifier: verifier,
        resource: RESOURCE,
      };

      const first = await token(form);

      expect(first.status).toBe(200);
      expect(first.headers["cache-control"]).toBe("no-store");
      expect(first.body).toEqual({
        access_token: expect.stringMatching(/^anco_[A-Za-z0-9_-]{43}$/),
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: expect.stringMatching(/^ancr_[A-Za-z0-9_-]{43}$/),
        scope: "tasks:read tasks:write",
      });
      expect(redirect.searchParams.get("state")).toBe("state-123");
      expect(redirect.searchParams.get("iss")).toBe(ISSUER);

      const replay = await token(form);

      expect(replay.status).toBe(400);
      expect(replay.body.error).toBe("invalid_grant");
      // Reusing a code ends the grant it created.
      expect(
        (await withBearer(first.body.access_token).get("/tasks")).status,
      ).toBe(401);
    });

    it("refuses a wrong code verifier and burns the code", async () => {
      const clientId = await registerClient();
      const verifier = newVerifier();
      const redirect = await approve(
        await startAuthorization(clientId, verifier),
      );
      const form = {
        grant_type: "authorization_code",
        code: redirect.searchParams.get("code"),
        redirect_uri: CLAUDE_CALLBACK,
        client_id: clientId,
      };

      const wrong = await token({ ...form, code_verifier: newVerifier() });
      const right = await token({ ...form, code_verifier: verifier });

      expect(wrong.status).toBe(400);
      expect(wrong.body.error).toBe("invalid_grant");
      expect(right.body.error).toBe("invalid_grant");
    });

    it("refuses another client's code", async () => {
      const clientId = await registerClient();
      const otherClientId = await registerClient();
      const verifier = newVerifier();
      const redirect = await approve(
        await startAuthorization(clientId, verifier),
      );

      const response = await token({
        grant_type: "authorization_code",
        code: redirect.searchParams.get("code"),
        redirect_uri: CLAUDE_CALLBACK,
        client_id: otherClientId,
        code_verifier: verifier,
      });

      expect(response.body.error).toBe("invalid_grant");
    });

    it.each([
      [{ grant_type: "password" }, 400, "unsupported_grant_type"],
      [{ grant_type: "client_credentials" }, 400, "unsupported_grant_type"],
      [{}, 400, "invalid_request"],
      [
        {
          grant_type: "refresh_token",
          refresh_token: "ancr_x",
          client_id: "nobody",
        },
        401,
        "invalid_client",
      ],
    ])("answers %j with an OAuth error", async (form, status, error) => {
      const response = await token(form);

      expect(response.status).toBe(status);
      expect(response.body.error).toBe(error);
    });

    it("rotates refresh tokens", async () => {
      const { clientId, tokens } = await connect();

      const refreshed = await token({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: clientId,
        resource: RESOURCE,
      });

      expect(refreshed.status).toBe(200);
      expect(refreshed.body.refresh_token).not.toBe(tokens.refresh_token);
      expect(refreshed.body.access_token).not.toBe(tokens.access_token);
      expect((await withBearer(tokens.access_token).get("/tasks")).status).toBe(
        401,
      );
      expect(
        (await withBearer(refreshed.body.access_token).get("/tasks")).status,
      ).toBe(200);
    });

    it("lets a just-replaced refresh token work once more, then ends the grant", async () => {
      const { clientId, tokens } = await connect();
      const refresh = (refreshToken) =>
        token({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
        });

      const first = await refresh(tokens.refresh_token);
      // The response was lost; the client tries the old token again.
      const retried = await refresh(tokens.refresh_token);

      expect(first.status).toBe(200);
      expect(retried.status).toBe(200);

      await db
        .update(oauthGrants)
        .set({ rotatedAt: new Date(Date.now() - 10 * MINUTE_IN_MS) });

      // Long after the rotation the replaced token is a sign of theft.
      const stale = await refresh(first.body.refresh_token);

      expect(stale.status).toBe(400);
      expect(stale.body.error).toBe("invalid_grant");
      expect(
        (await withBearer(retried.body.access_token).get("/tasks")).status,
      ).toBe(401);
      expect((await refresh(retried.body.refresh_token)).status).toBe(400);
    });

    it("refuses a refresh that adds scopes or targets another resource", async () => {
      const { clientId, tokens } = await connect({ scope: "tasks:read" });
      const base = {
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: clientId,
      };

      const wider = await token({ ...base, scope: "tasks:read tasks:write" });
      const otherResource = await token({
        ...base,
        resource: "https://other.example/mcp",
      });

      expect(wider.body.error).toBe("invalid_scope");
      expect(otherResource.body.error).toBe("invalid_target");
    });

    it("revokes a grant with either token", async () => {
      const { clientId, tokens } = await connect();

      const response = await request(app)
        .post("/oauth/revoke")
        .type("form")
        .send({ token: tokens.refresh_token, client_id: clientId });

      expect(response.status).toBe(200);
      expect((await withBearer(tokens.access_token).get("/tasks")).status).toBe(
        401,
      );
      expect(
        (
          await token({
            grant_type: "refresh_token",
            refresh_token: tokens.refresh_token,
            client_id: clientId,
          })
        ).body.error,
      ).toBe("invalid_grant");
    });
  });

  describe("access tokens", () => {
    it("reach resources within their scopes only", async () => {
      const { tokens } = await connect({ scope: "tasks:read" });
      const api = withBearer(tokens.access_token);

      expect((await api.get("/tasks")).status).toBe(200);

      const write = await api.post("/tasks").send({
        id: "4cbd7450-6231-43eb-96a2-3be6d2b1d532",
        title: "From Claude",
      });
      const projects = await api.get("/projects");
      const account = await api.get("/me/tokens");

      expect(write.status).toBe(403);
      expect(write.body.error.code).toBe("INSUFFICIENT_SCOPE");
      expect(projects.status).toBe(403);
      expect(account.status).toBe(403);
      expect(account.body.error.code).toBe("SESSION_REQUIRED");
    });

    it("stop working when they expire", async () => {
      const { tokens } = await connect();

      await db
        .update(oauthGrants)
        .set({ accessTokenExpiresAt: new Date(Date.now() - 1000) });

      expect((await withBearer(tokens.access_token).get("/tasks")).status).toBe(
        401,
      );
    });
  });

  describe("connected apps", () => {
    it("lists and disconnects grants", async () => {
      const { tokens } = await connect();

      const list = await session.get("/me/connections");

      expect(list.status).toBe(200);
      expect(list.body).toEqual([
        {
          id: expect.any(String),
          clientName: "Claude",
          redirectHost: "claude.ai",
          scopes: ["tasks:read", "tasks:write"],
          createdAt: expect.any(String),
          lastUsedAt: expect.any(String),
        },
      ]);

      const removed = await session.delete(
        `/me/connections/${list.body[0].id}`,
      );

      expect(removed.status).toBe(204);
      expect((await session.get("/me/connections")).body).toEqual([]);
      expect((await withBearer(tokens.access_token).get("/tasks")).status).toBe(
        401,
      );
    });

    it("is closed to OAuth tokens", async () => {
      const { tokens } = await connect();

      const response = await withBearer(tokens.access_token).get(
        "/me/connections",
      );

      expect(response.status).toBe(403);
    });
  });

  describe("client ID metadata documents", () => {
    it("signs in a client identified by its metadata URL", async () => {
      const { tokens } = await connect({ clientId: CIMD_CLIENT_ID });

      expect(fetch).toHaveBeenCalledWith(
        CIMD_CLIENT_ID,
        expect.objectContaining({ redirect: "error" }),
      );
      expect((await withBearer(tokens.access_token).get("/tasks")).status).toBe(
        200,
      );
      expect((await session.get("/me/connections")).body[0].clientName).toBe(
        "claude.ai",
      );
    });

    it("matches loopback redirects on any port", async () => {
      const signed = await startAuthorization(CIMD_CLIENT_ID, newVerifier(), {
        redirect_uri: "http://localhost:51234/callback",
      });

      expect(signed).toBeTruthy();
    });

    it("refuses documents from other hosts or with another client_id", async () => {
      fetch.mockImplementation(async () =>
        jsonResponse({
          client_id: "https://claude.ai/other",
          redirect_uris: [CLAUDE_CALLBACK],
        }),
      );

      const mismatched = readRedirect(
        await authorize(authorizeParams(CIMD_CLIENT_ID, newVerifier())),
      );
      const otherHost = readRedirect(
        await authorize(
          authorizeParams("https://evil.example/client", newVerifier()),
        ),
      );

      expect(mismatched.searchParams.get("error")).toBe("invalid_client");
      expect(otherHost.searchParams.get("error")).toBe("invalid_client");
      expect(fetch).not.toHaveBeenCalledWith(
        "https://evil.example/client",
        expect.anything(),
      );
    });
  });

  it("stores only hashes of tokens", async () => {
    const { tokens } = await connect();
    const [grant] = await db.select().from(oauthGrants);
    const stored = JSON.stringify(grant);

    expect(stored).not.toContain(tokens.access_token);
    expect(stored).not.toContain(tokens.refresh_token);
    expect(
      await db
        .select({ id: oauthGrants.id })
        .from(oauthGrants)
        .where(eq(oauthGrants.clientId, grant.clientId)),
    ).toHaveLength(1);
  });
});
