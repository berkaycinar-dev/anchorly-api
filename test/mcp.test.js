import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEV_USER } from "../src/constants/devUser.js";
import { oauthGrants, tasks } from "../src/db/schema/index.js";
import { createCodeChallenge } from "../src/lib/oauth.js";
import {
  createAuthorizationCode,
  exchangeAuthorizationCode,
} from "../src/services/oauthService.js";
import { createSession } from "../src/services/authService.js";
import { TEST_AUTH } from "./helpers/auth.js";
import { createTestApp } from "./helpers/app.js";
import { useTestDatabase } from "./helpers/database.js";

const ISSUER = "https://api.anchorly.example";
const RESOURCE = `${ISSUER}/mcp`;
const METADATA_URL = `${ISSUER}/.well-known/oauth-protected-resource/mcp`;
const CLIENT_ID = "https://claude.ai/oauth/test-client-metadata";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const ACCEPT = "application/json, text/event-stream";

describe("remote MCP at /mcp", () => {
  const testDatabase = useTestDatabase();
  let server;
  let db;

  beforeEach(async () => {
    db = testDatabase.db;
    const app = createTestApp({
      database: testDatabase.database,
      oauth: { issuer: ISSUER, resource: RESOURCE, cimdHosts: ["claude.ai"] },
      // The tools call this API over loopback, so the test app listens.
      internalApiUrl: () => `http://127.0.0.1:${server.address().port}`,
    });

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  async function grant(scopes = ["tasks:read", "tasks:write"]) {
    const verifier = randomBytes(32).toString("base64url");
    const code = await createAuthorizationCode(db, {
      userId: DEV_USER.id,
      request: {
        clientId: CLIENT_ID,
        clientName: "claude.ai",
        redirectUri: CALLBACK,
        codeChallenge: createCodeChallenge(verifier),
        resource: RESOURCE,
        scopes,
      },
    });
    const tokens = await exchangeAuthorizationCode(db, {
      code,
      clientId: CLIENT_ID,
      redirectUri: CALLBACK,
      codeVerifier: verifier,
    });

    return tokens.access_token;
  }

  let nextId = 1;

  function rpc(token, method, params = {}) {
    const call = request(server)
      .post("/mcp")
      .set("Accept", ACCEPT)
      .send({ jsonrpc: "2.0", id: nextId++, method, params });

    return token ? call.set("Authorization", `Bearer ${token}`) : call;
  }

  async function callTool(token, name, args = {}) {
    const response = await rpc(token, "tools/call", { name, arguments: args });

    expect(response.status, response.text).toBe(200);
    return response.body.result;
  }

  it("serves protected resource metadata at both well-known paths", async () => {
    for (const path of [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ]) {
      const response = await request(server).get(path);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        bearer_methods_supported: ["header"],
      });
      expect(response.body.scopes_supported).toContain("tasks:write");
    }
  });

  it("answers 401 with the metadata pointer when there is no token", async () => {
    const response = await rpc(null, "initialize");

    expect(response.status).toBe(401);
    expect(response.headers["www-authenticate"]).toBe(
      `Bearer resource_metadata="${METADATA_URL}"`,
    );
  });

  it("refuses session tokens, personal access tokens and unknown tokens", async () => {
    const { accessToken: sessionToken } = await createSession(db, {
      userId: DEV_USER.id,
      deviceName: "Test runner",
      auth: TEST_AUTH,
    });
    const session = request
      .agent(server)
      .set("Authorization", `Bearer ${sessionToken}`);
    const pat = (
      await session
        .post("/me/tokens")
        .send({ name: "Script", scopes: ["tasks:read"] })
    ).body.token;

    for (const token of [sessionToken, pat, `anco_${"x".repeat(43)}`]) {
      const response = await rpc(token, "tools/list");

      expect(response.status).toBe(401);
      expect(response.headers["www-authenticate"]).toContain(
        'error="invalid_token"',
      );
      expect(response.headers["www-authenticate"]).toContain(
        `resource_metadata="${METADATA_URL}"`,
      );
    }
  });

  it("refuses a token issued for another resource", async () => {
    const token = await grant();

    await db
      .update(oauthGrants)
      .set({ resource: "https://elsewhere.example/mcp" });

    expect((await rpc(token, "tools/list")).status).toBe(401);
  });

  it("lists the anchorly-mcp tools", async () => {
    const token = await grant();
    const response = await rpc(token, "tools/list");

    expect(response.status).toBe(200);
    expect(response.body.result.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["list_tasks", "create_task", "get_today"]),
    );
  });

  it("runs tools against the user's data through the REST API", async () => {
    const token = await grant();

    const created = await callTool(token, "create_task", {
      title: "From Claude mobile",
    });

    expect(created.isError).toBeFalsy();

    const [row] = await db
      .select()
      .from(tasks)
      .where(eq(tasks.userId, DEV_USER.id));

    expect(row.title).toBe("From Claude mobile");

    const listed = await callTool(token, "list_tasks", { status: "all" });

    expect(JSON.parse(listed.content[0].text).tasks[0].title).toBe(
      "From Claude mobile",
    );
  });

  it("keeps the grant's scopes", async () => {
    const token = await grant(["tasks:read"]);

    const result = await callTool(token, "create_task", {
      title: "Not allowed",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Reconnect Anchorly in Claude/);
    expect(await db.select().from(tasks)).toEqual([]);
  });

  it("has no SSE stream or session to open", async () => {
    const token = await grant();
    const response = await request(server)
      .get("/mcp")
      .set("Authorization", `Bearer ${token}`)
      .set("Accept", "text/event-stream");

    expect(response.status).toBe(405);
    expect(response.headers.allow).toBe("POST");
  });

  it("is not mounted without OAuth", async () => {
    const plain = createTestApp({ database: testDatabase.database });

    expect((await request(plain).post("/mcp")).status).toBe(404);
    expect(
      (await request(plain).get("/.well-known/oauth-protected-resource"))
        .status,
    ).toBe(404);
  });
});
