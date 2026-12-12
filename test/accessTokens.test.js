import { eq } from "drizzle-orm";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { DEV_USER } from "../src/constants/devUser.js";
import {
  ACCESS_TOKEN_SCOPES,
  DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS,
  MAX_ACTIVE_ACCESS_TOKENS,
} from "../src/constants/personalAccessTokens.js";
import {
  personalAccessTokens,
  projects,
  routines,
  tasks,
  users,
} from "../src/db/schema/index.js";
import { createLogger } from "../src/lib/logger.js";
import { hashToken } from "../src/lib/tokens.js";
import { signedInAs } from "./helpers/auth.js";
import { createTestApp } from "./helpers/app.js";
import { useTestDatabase } from "./helpers/database.js";

const TOKEN_PATTERN = /^anc_[A-Za-z0-9_-]{43}$/;
const DAY_IN_MS = 24 * 60 * 60 * 1000;
const otherUser = {
  id: "22222222-2222-4222-8222-222222222222",
  email: "other@example.com",
};
const otherProjectId = "678e4529-fa35-432c-8baa-6a1298ba43f1";
const otherTaskId = "4cbd7450-6231-43eb-96a2-3be6d2b1d532";
const ownTaskId = "0ddd41bd-4d45-4fa4-8c46-5cf610c1f634";

describe("personal access tokens", () => {
  const testDatabase = useTestDatabase();
  let app;
  let db;
  let api;

  beforeEach(async () => {
    app = createTestApp({ database: testDatabase.database });
    db = testDatabase.db;
    api = await signedInAs(app, db);
  });

  async function createToken(body = {}, session = api) {
    const response = await session.post("/me/tokens").send({
      name: "Claude Code",
      scopes: ["tasks:read", "tasks:write"],
      ...body,
    });

    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  }

  function withToken(token) {
    return request.agent(app).set("Authorization", `Bearer ${token}`);
  }

  function expectError(response, status, code) {
    expect(response.status).toBe(status);
    expect(response.body.error.code).toBe(code);
  }

  describe("management with a session", () => {
    it("creates a token and returns the plain value only once", async () => {
      const created = await createToken({ expiresInDays: 30 });

      expect(created).toMatchObject({
        name: "Claude Code",
        scopes: ["tasks:read", "tasks:write"],
        lastUsedAt: null,
      });
      expect(created.token).toMatch(TOKEN_PATTERN);
      expect(created.token.startsWith(created.prefix)).toBe(true);
      expect(created.prefix).toHaveLength(10);
      expect(
        new Date(created.expiresAt) - new Date(created.createdAt),
      ).toBeCloseTo(30 * DAY_IN_MS, -4);

      const list = await api.get("/me/tokens");

      expect(list.status).toBe(200);
      expect(list.body).toEqual([
        {
          id: created.id,
          name: "Claude Code",
          prefix: created.prefix,
          scopes: ["tasks:read", "tasks:write"],
          createdAt: created.createdAt,
          lastUsedAt: null,
          expiresAt: created.expiresAt,
        },
      ]);
      expect(JSON.stringify(list.body)).not.toContain(created.token);
    });

    it("stores only the SHA-256 hash of the token", async () => {
      const created = await createToken();
      const [row] = await db.select().from(personalAccessTokens);

      expect(row.tokenHash).toBe(hashToken(created.token));
      expect(JSON.stringify(row)).not.toContain(created.token);
    });

    it("gives tokens the default lifetime when none is given", async () => {
      const created = await createToken();

      expect(
        new Date(created.expiresAt) - new Date(created.createdAt),
      ).toBeCloseTo(DEFAULT_ACCESS_TOKEN_EXPIRY_DAYS * DAY_IN_MS, -4);
    });

    it("creates tokens that never expire only when asked with null", async () => {
      const created = await createToken({ expiresInDays: null });

      expect(created.expiresAt).toBeNull();
    });

    it("rejects unknown scopes, empty names and unsupported lifetimes", async () => {
      for (const body of [
        { name: "x", scopes: ["account:write"] },
        { name: "x", scopes: [] },
        { name: "x", scopes: ["tasks:read", "tasks:read"] },
        { name: " ", scopes: ["tasks:read"] },
        { name: "x", scopes: ["tasks:read"], expiresInDays: 3 },
        { name: "x", scopes: ["tasks:read"], token: "anc_chosen" },
      ]) {
        expectError(
          await api.post("/me/tokens").send(body),
          400,
          "VALIDATION_ERROR",
        );
      }
    });

    it("accepts every scope from the single list", async () => {
      const created = await createToken({ scopes: ACCESS_TOKEN_SCOPES });

      expect(created.scopes).toEqual(ACCESS_TOKEN_SCOPES);
    });

    it(`allows at most ${MAX_ACTIVE_ACCESS_TOKENS} active tokens per user`, async () => {
      const tokens = [];

      for (let index = 0; index < MAX_ACTIVE_ACCESS_TOKENS; index += 1) {
        tokens.push(await createToken({ name: `Token ${index}` }));
      }

      expectError(
        await api
          .post("/me/tokens")
          .send({ name: "One too many", scopes: ["tasks:read"] }),
        409,
        "TOKEN_LIMIT_REACHED",
      );

      await api.delete(`/me/tokens/${tokens[0].id}`).expect(204);
      await createToken({ name: "Fits again" });
    });

    it("revokes a token so it stops working at once", async () => {
      const created = await createToken();

      expect((await withToken(created.token).get("/tasks")).status).toBe(200);

      const revoke = await api.delete(`/me/tokens/${created.id}`);

      expect(revoke.status).toBe(204);
      expect((await api.get("/me/tokens")).body).toEqual([]);
      expectError(
        await withToken(created.token).get("/tasks"),
        401,
        "UNAUTHORIZED",
      );
      expectError(
        await api.delete(`/me/tokens/${created.id}`),
        404,
        "NOT_FOUND",
      );
    });
  });

  describe("authentication", () => {
    it("acts as the token's user", async () => {
      await db.insert(tasks).values({
        userId: DEV_USER.id,
        id: ownTaskId,
        title: "Own task",
        position: 0,
      });
      const created = await createToken();

      const response = await withToken(created.token).get("/tasks");

      expect(response.status).toBe(200);
      expect(response.body.map((task) => task.title)).toEqual(["Own task"]);
    });

    it("rejects an unknown token", async () => {
      expectError(
        await withToken(`anc_${"a".repeat(43)}`).get("/tasks"),
        401,
        "UNAUTHORIZED",
      );
    });

    it("rejects an expired token", async () => {
      const created = await createToken({ expiresInDays: 7 });

      await db
        .update(personalAccessTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(personalAccessTokens.id, created.id));

      expectError(
        await withToken(created.token).get("/tasks"),
        401,
        "UNAUTHORIZED",
      );
      expect((await api.get("/me/tokens")).body).toEqual([]);
    });

    it("stops working when the account is deleted", async () => {
      const created = await createToken();

      await db.delete(users).where(eq(users.id, DEV_USER.id));

      expectError(
        await withToken(created.token).get("/tasks"),
        401,
        "UNAUTHORIZED",
      );
    });

    it("records the last use at most every few minutes", async () => {
      const created = await createToken();
      const lastUsed = async () =>
        (
          await db
            .select({ at: personalAccessTokens.lastUsedAt })
            .from(personalAccessTokens)
        )[0].at;

      await withToken(created.token).get("/tasks").expect(200);
      const first = await lastUsed();

      expect(first).toBeInstanceOf(Date);

      await withToken(created.token).get("/tasks").expect(200);
      expect(await lastUsed()).toEqual(first);

      const longAgo = new Date(Date.now() - 10 * 60 * 1000);
      await db.update(personalAccessTokens).set({ lastUsedAt: longAgo });
      await withToken(created.token).get("/tasks").expect(200);

      expect((await lastUsed()).getTime()).toBeGreaterThan(longAgo.getTime());
      expect((await api.get("/me/tokens")).body[0].lastUsedAt).not.toBeNull();
    });
  });

  describe("scopes", () => {
    it("allows only what the scopes cover", async () => {
      const readOnly = await createToken({ scopes: ["tasks:read"] });
      const client = withToken(readOnly.token);

      expect((await client.get("/tasks")).status).toBe(200);

      const write = await client
        .post("/tasks")
        .send({ id: ownTaskId, title: "Not allowed", order: 0 });

      expectError(write, 403, "INSUFFICIENT_SCOPE");
      expect(write.body.error.message).toContain("tasks:write");
      expect(write.headers["www-authenticate"]).toContain(
        'error="insufficient_scope"',
      );
      expectError(await client.get("/projects"), 403, "INSUFFICIENT_SCOPE");
      expectError(await client.get("/routines"), 403, "INSUFFICIENT_SCOPE");
      expect(await db.select().from(tasks)).toEqual([]);
    });

    it("lets a write scope create, update and complete tasks", async () => {
      const created = await createToken();
      const client = withToken(created.token);

      const task = await client
        .post("/tasks")
        .send({ id: ownTaskId, title: "From a token", order: 0 });

      expect(task.status).toBe(201);

      const done = await client
        .patch(`/tasks/${ownTaskId}`)
        .send({ completed: true, completedAt: "2026-12-04" });

      expect(done.status).toBe(200);
      expect(done.body.completed).toBe(true);
    });

    it("reads projects and routines but never changes them", async () => {
      const created = await createToken({
        scopes: ["projects:read", "routines:read"],
      });
      const client = withToken(created.token);

      expect((await client.get("/projects")).status).toBe(200);
      expect((await client.get("/routines")).status).toBe(200);
      expect((await client.get("/routines/checks")).status).toBe(200);
      expectError(
        await client.post("/projects").send({ id: otherProjectId, name: "P" }),
        403,
        "INSUFFICIENT_SCOPE",
      );
      expectError(
        await client
          .put(`/routines/${otherProjectId}/checks/2026-12-04`)
          .send({ checked: true }),
        403,
        "INSUFFICIENT_SCOPE",
      );
      expect(await db.select().from(projects)).toEqual([]);
      expect(await db.select().from(routines)).toEqual([]);
    });

    it("lets write scopes change projects and check routines", async () => {
      const created = await createToken({
        scopes: ["projects:write", "routines:write"],
      });
      const client = withToken(created.token);
      const projectId = "0c7d3c1e-5d8b-4e4c-9f3a-2b6f1a9d8e71";
      const routineId = "a3f1c2d4-6b7e-4f80-9a1b-2c3d4e5f6a7b";

      const project = await client
        .post("/projects")
        .send({ id: projectId, name: "From a token", color: "indigo" });

      expect(project.status).toBe(201);
      expect(project.body).toEqual({
        id: projectId,
        name: "From a token",
        color: "indigo",
      });

      const renamed = await client
        .patch(`/projects/${projectId}`)
        .send({ name: "Renamed" });

      expect(renamed.status).toBe(200);
      expect(renamed.body.name).toBe("Renamed");

      const routine = await client
        .post("/routines")
        .send({ id: routineId, title: "Stretch" });

      expect(routine.status).toBe(201);

      const check = await client
        .put(`/routines/${routineId}/checks/2026-12-04`)
        .send({ checked: true });

      expect(check.status).toBe(200);
      expect(check.body).toEqual({
        routineId,
        date: "2026-12-04",
        checked: true,
      });

      const uncheck = await client
        .put(`/routines/${routineId}/checks/2026-12-04`)
        .send({ checked: false });

      expect(uncheck.body.checked).toBe(false);
      expect(
        (await client.patch(`/routines/${routineId}`).send({ title: "Yoga" }))
          .status,
      ).toBe(200);
      expect(
        (
          await client
            .post("/routines/reorder")
            .send({ orderedIds: [routineId] })
        ).status,
      ).toBe(204);
      expect((await client.delete(`/routines/${routineId}`)).status).toBe(204);
      expect((await client.delete(`/projects/${projectId}`)).status).toBe(204);
    });

    it("needs tasks:write to stop a repeating series", async () => {
      const groupId = "c0ffee00-0000-4000-8000-000000000001";
      const readOnly = withToken(
        (await createToken({ scopes: ["tasks:read", "routines:read"] })).token,
      );

      expectError(
        await readOnly
          .post(`/tasks/series/${groupId}/stop`)
          .send({ endDate: "2026-12-04" }),
        403,
        "INSUFFICIENT_SCOPE",
      );
      expectError(
        await readOnly
          .post("/routines/reorder")
          .send({ orderedIds: [groupId] }),
        403,
        "INSUFFICIENT_SCOPE",
      );

      await db.insert(tasks).values({
        userId: DEV_USER.id,
        id: ownTaskId,
        title: "Stretch",
        date: "2026-12-05",
        position: 0,
        repeat: "daily",
        repeatGroupId: groupId,
      });

      const writer = withToken((await createToken()).token);
      const stopped = await writer
        .post(`/tasks/series/${groupId}/stop`)
        .send({ endDate: "2026-12-04" });

      expect(stopped.status).toBe(200);
      expect(stopped.body.removedIds).toEqual([ownTaskId]);
    });

    it("keeps write scopes from reading", async () => {
      const created = await createToken({
        scopes: ["projects:write", "routines:write"],
      });
      const client = withToken(created.token);

      for (const path of ["/projects", "/routines", "/routines/checks"]) {
        const response = await client.get(path);

        expectError(response, 403, "INSUFFICIENT_SCOPE");
        expect(response.body.error.message).toContain(
          path === "/projects" ? "projects:read" : "routines:read",
        );
      }

      expectError(await client.get("/tasks"), 403, "INSUFFICIENT_SCOPE");
    });
  });

  describe("endpoints closed to tokens", () => {
    const CLOSED = [
      ["get", "/me"],
      ["patch", "/me", { displayName: "Token" }],
      ["delete", "/me", { password: "anything at all" }],
      ["post", "/me/password", {}],
      ["post", "/me/email", {}],
      ["post", "/me/terms", { accept: true }],
      ["get", "/me/sessions"],
      ["delete", "/me/sessions"],
      ["get", "/me/export"],
      ["get", "/me/settings"],
      ["patch", "/me/settings", { theme: "black" }],
      ["get", "/me/tokens"],
      ["post", "/me/tokens", { name: "Child", scopes: ["tasks:read"] }],
      ["post", "/import", {}],
      ["post", "/auth/logout"],
      ["post", "/auth/resend-verification"],
    ];

    it("answers SESSION_REQUIRED even with every scope", async () => {
      const created = await createToken({ scopes: ACCESS_TOKEN_SCOPES });
      const client = withToken(created.token);

      for (const [method, path, body] of CLOSED) {
        const response = await client[method](path).send(body ?? {});

        expect(response.status, `${method.toUpperCase()} ${path}`).toBe(403);
        expect(response.body.error.code).toBe("SESSION_REQUIRED");
      }

      expect(await db.select().from(personalAccessTokens)).toHaveLength(1);
    });

    it("cannot revoke a token, not even itself", async () => {
      const created = await createToken();

      expectError(
        await withToken(created.token).delete(`/me/tokens/${created.id}`),
        403,
        "SESSION_REQUIRED",
      );
      expect((await api.get("/me/tokens")).body).toHaveLength(1);
    });
  });

  describe("isolation", () => {
    beforeEach(async () => {
      await db.insert(users).values(otherUser);
      await db
        .insert(projects)
        .values({ userId: otherUser.id, id: otherProjectId, name: "Theirs" });
      await db.insert(tasks).values({
        userId: otherUser.id,
        id: otherTaskId,
        projectId: otherProjectId,
        title: "Their task",
        position: 0,
      });
    });

    it("never reads or changes another user's data", async () => {
      const created = await createToken({ scopes: ACCESS_TOKEN_SCOPES });
      const client = withToken(created.token);

      expect((await client.get("/tasks")).body).toEqual([]);
      expect((await client.get("/projects")).body).toEqual([]);
      expectError(
        await client.patch(`/tasks/${otherTaskId}`).send({ completed: true }),
        404,
        "NOT_FOUND",
      );
      expectError(
        await client.post("/tasks").send({
          id: ownTaskId,
          title: "Sneaky",
          order: 0,
          projectId: otherProjectId,
        }),
        400,
        "VALIDATION_ERROR",
      );

      const [theirTask] = await db
        .select()
        .from(tasks)
        .where(eq(tasks.userId, otherUser.id));

      expect(theirTask.title).toBe("Their task");
      expect(theirTask.completed).toBe(false);
    });

    it("lists and revokes only the user's own tokens", async () => {
      const theirSession = await signedInAs(app, db, { userId: otherUser.id });
      const theirs = await createToken({ name: "Theirs" }, theirSession);
      await createToken({ name: "Mine" });

      expect((await api.get("/me/tokens")).body.map((t) => t.name)).toEqual([
        "Mine",
      ]);
      expectError(
        await api.delete(`/me/tokens/${theirs.id}`),
        404,
        "NOT_FOUND",
      );
      expect((await withToken(theirs.token).get("/tasks")).status).toBe(200);
    });
  });

  describe("rate limit", () => {
    it("limits failed token attempts per IP but not successful ones", async () => {
      const limited = createTestApp({
        database: testDatabase.database,
        rateLimits: { accessTokenAuth: { windowMs: 60 * 1000, limit: 2 } },
      });
      const session = await signedInAs(limited, db);
      const created = await createToken({}, session);
      const call = (token) =>
        request(limited).get("/tasks").set("Authorization", `Bearer ${token}`);

      for (let index = 0; index < 5; index += 1) {
        expect((await call(created.token)).status).toBe(200);
      }

      const wrong = `anc_${"b".repeat(43)}`;

      expect((await call(wrong)).status).toBe(401);
      expect((await call(wrong)).status).toBe(401);
      expectError(await call(wrong), 429, "TOO_MANY_REQUESTS");
      expectError(await call(created.token), 429, "TOO_MANY_REQUESTS");
    });
  });

  it("never writes the token to the request log", async () => {
    const lines = [];
    const logger = createLogger({
      level: "info",
      destination: { write: (chunk) => lines.push(chunk) },
    });
    const logged = createTestApp({
      database: testDatabase.database,
      logger,
      logRequests: true,
    });
    const created = await createToken();

    await request(logged)
      .get("/tasks?token=" + created.token.slice(0, 4))
      .set("Authorization", `Bearer ${created.token}`)
      .expect(200);
    await request(logged)
      .get("/tasks")
      .set("Authorization", `Bearer ${created.token}x`)
      .expect(401);

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(created.token);
  });
});
