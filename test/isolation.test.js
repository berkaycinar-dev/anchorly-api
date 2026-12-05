import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEV_USER } from "../src/constants/devUser.js";
import {
  emailTokens,
  oauthAuthorizationCodes,
  oauthGrants,
  personalAccessTokens,
  projects,
  routineChecks,
  routines,
  sessions,
  tasks,
  userSettings,
  users,
} from "../src/db/schema/index.js";
import { signedInAs } from "./helpers/auth.js";
import { createTestApp } from "./helpers/app.js";
import { useTestDatabase } from "./helpers/database.js";

const victim = {
  id: "99999999-9999-4999-8999-999999999999",
  email: "victim@example.com",
};
const projectId = "678e4529-fa35-432c-8baa-6a1298ba43f1";
const routineId = "88444dfd-8be1-4578-956f-037a0b71e8b7";
const taskId = "4cbd7450-6231-43eb-96a2-3be6d2b1d532";
const ownTaskId = "0ddd41bd-4d45-4fa4-8c46-5cf610c1f634";
const checkDate = "2026-10-28";
const victimSessionId = "5f1c4d7a-6b8e-4c9f-8a01-b3c4d5e6f708";
const victimAccessTokenId = "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const victimGrantId = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";

const USER_DATA_TABLES = {
  users,
  email_tokens: emailTokens,
  personal_access_tokens: personalAccessTokens,
  oauth_grants: oauthGrants,
  oauth_authorization_codes: oauthAuthorizationCodes,
  user_settings: userSettings,
  projects,
  routines,
  routine_checks: routineChecks,
  sessions,
  tasks,
};

const SYSTEM_TABLES = ["oauth_clients", "rate_limits"];

async function seedVictim(db) {
  await db.insert(users).values(victim);
  await db.insert(userSettings).values({ userId: victim.id, theme: "pink" });
  await db
    .insert(projects)
    .values({ userId: victim.id, id: projectId, name: "Victim project" });
  await db.insert(routines).values({
    userId: victim.id,
    id: routineId,
    title: "Victim routine",
    position: 0,
  });
  await db.insert(routineChecks).values({
    userId: victim.id,
    routineId,
    date: checkDate,
    checked: true,
  });
  await db.insert(tasks).values({
    userId: victim.id,
    id: taskId,
    projectId,
    title: "Victim task",
    position: 0,
  });
  await db.insert(emailTokens).values({
    userId: victim.id,
    purpose: "verify_email",
    tokenHash: "victim-email-token-hash",
    email: victim.email,
    expiresAt: new Date("2026-11-30T00:00:00Z"),
  });
  await db.insert(personalAccessTokens).values({
    id: victimAccessTokenId,
    userId: victim.id,
    name: "Victim script",
    tokenHash: "victim-access-token-hash",
    prefix: "anc_victim",
    scopes: ["tasks:read", "tasks:write"],
  });
  await db.insert(oauthGrants).values({
    id: victimGrantId,
    userId: victim.id,
    clientId: "https://claude.ai/oauth/metadata",
    clientName: "claude.ai",
    redirectHost: "claude.ai",
    resource: "https://mcp.example.com/mcp",
    scopes: ["tasks:read"],
    accessTokenHash: "victim-oauth-access-hash",
    accessTokenExpiresAt: new Date("2026-11-30T00:00:00Z"),
    refreshTokenHash: "victim-oauth-refresh-hash",
    refreshTokenExpiresAt: new Date("2099-11-30T00:00:00Z"),
  });
  await db.insert(oauthAuthorizationCodes).values({
    codeHash: "victim-oauth-code-hash",
    userId: victim.id,
    clientId: "https://claude.ai/oauth/metadata",
    clientName: "claude.ai",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
    codeChallenge: "c".repeat(43),
    resource: "https://mcp.example.com/mcp",
    scopes: ["tasks:read"],
    expiresAt: new Date("2026-11-30T00:00:00Z"),
  });
  await db.insert(sessions).values({
    id: victimSessionId,
    userId: victim.id,
    tokenHash: "victim-token-hash",
    deviceName: "Victim phone",
    expiresAt: new Date("2026-11-30T00:00:00Z"),
  });
}

async function snapshotVictim(db) {
  const snapshot = {};

  for (const [name, table] of Object.entries(USER_DATA_TABLES)) {
    const ownerColumn = name === "users" ? table.id : table.userId;

    snapshot[name] = await db
      .select()
      .from(table)
      .where(eq(ownerColumn, victim.id))
      .orderBy(asc(ownerColumn));
  }

  return snapshot;
}

const ATTEMPTS = [
  {
    name: "rename the victim's project",
    send: (api) =>
      api.patch(`/projects/${projectId}`).send({ name: "Mine now" }),
    status: 404,
  },
  {
    name: "delete the victim's project",
    send: (api) => api.delete(`/projects/${projectId}`),
    status: 404,
  },
  {
    name: "rename the victim's routine",
    send: (api) =>
      api.patch(`/routines/${routineId}`).send({ title: "Mine now" }),
    status: 404,
  },
  {
    name: "delete the victim's routine",
    send: (api) => api.delete(`/routines/${routineId}`),
    status: 404,
  },
  {
    name: "uncheck the victim's routine",
    send: (api) =>
      api
        .put(`/routines/${routineId}/checks/${checkDate}`)
        .send({ checked: false }),
    status: 404,
  },
  {
    name: "edit the victim's task",
    send: (api) =>
      api
        .patch(`/tasks/${taskId}`)
        .send({ title: "Mine now", projectId: null }),
    status: 404,
  },
  {
    name: "delete the victim's task",
    send: (api) => api.delete(`/tasks/${taskId}`),
    status: 404,
  },
  {
    name: "reorder the victim's task",
    send: (api) => api.post("/tasks/reorder").send({ orderedIds: [taskId] }),
    status: 404,
  },
  {
    name: "delete the victim's task in a bulk request",
    send: (api) =>
      api
        .post("/tasks/bulk")
        .send({ operations: [{ type: "delete", id: taskId }] }),
    status: 404,
  },
  {
    name: "update the victim's task in a bulk request",
    send: (api) =>
      api.post("/tasks/bulk").send({
        operations: [
          {
            type: "update",
            id: taskId,
            patch: { completed: true, completedAt: checkDate },
          },
        ],
      }),
    status: 404,
  },
  {
    name: "create a task inside the victim's project",
    send: (api) =>
      api
        .post("/tasks")
        .send({ id: ownTaskId, title: "Sneaky", order: 0, projectId }),
    status: 400,
  },
  {
    name: "move an own task into the victim's project",
    send: async (api) => {
      await api.post("/tasks").send({ id: ownTaskId, title: "Own", order: 0 });

      return api.patch(`/tasks/${ownTaskId}`).send({ projectId });
    },
    status: 400,
  },
  {
    name: "reach the victim's name through /me",
    send: (api) => api.patch("/me").send({ displayName: "Mine now" }),
    status: 200,
  },
  {
    name: "change settings",
    send: (api) => api.patch("/me/settings").send({ theme: "black" }),
    status: 200,
  },
  {
    name: "sign out the victim's session",
    send: (api) => api.delete(`/me/sessions/${victimSessionId}`),
    status: 404,
  },
  {
    name: "revoke the victim's personal access token",
    send: (api) => api.delete(`/me/tokens/${victimAccessTokenId}`),
    status: 404,
  },
  {
    name: "disconnect the victim's OAuth app",
    send: (api) => api.delete(`/me/connections/${victimGrantId}`),
    status: 404,
  },
  {
    name: "sign out every other session",
    send: (api) => api.delete("/me/sessions"),
    status: 204,
  },
  {
    name: "create a project with the victim's project id",
    send: (api) =>
      api.post("/projects").send({ id: projectId, name: "Victim project" }),
    status: 201,
  },
  {
    name: "create a task with the victim's task id",
    send: (api) =>
      api.post("/tasks").send({ id: taskId, title: "Victim task", order: 0 }),
    status: 201,
  },
];

describe("user isolation", () => {
  const testDatabase = useTestDatabase();
  let app;
  let api;

  beforeEach(async () => {
    app = createTestApp({ database: testDatabase.database });
    api = await signedInAs(app, testDatabase.db);
    await seedVictim(testDatabase.db);
  });

  it("covers every table that holds user data", async () => {
    const result = await testDatabase.db.execute(
      sql`select tablename from pg_tables where schemaname = 'public' order by tablename`,
    );

    expect(result.rows.map((row) => row.tablename)).toEqual(
      [...Object.keys(USER_DATA_TABLES), ...SYSTEM_TABLES].sort(),
    );
  });

  describe("reading never shows another user's data", () => {
    it("lists only the current user's projects, routines, checks and tasks", async () => {
      const [projectList, routineList, checkList, taskList] = await Promise.all(
        ["/projects", "/routines", "/routines/checks", "/tasks"].map((path) =>
          api.get(path),
        ),
      );

      expect(projectList.body).toEqual([]);
      expect(routineList.body).toEqual([]);
      expect(checkList.body).toEqual([]);
      expect(taskList.body).toEqual([]);
    });

    it("lists only the current user's personal access tokens", async () => {
      const response = await api.get("/me/tokens");

      expect(response.body).toEqual([]);
    });

    it("lists only the current user's connected apps", async () => {
      const response = await api.get("/me/connections");

      expect(response.body).toEqual([]);
    });

    it("lists only the current user's sessions", async () => {
      const response = await api.get("/me/sessions");

      expect(response.body.map((session) => session.deviceName)).toEqual([
        "Test runner",
      ]);
    });

    it("exports only the current user's data", async () => {
      await testDatabase.db
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, DEV_USER.id));

      const response = await api.get("/me/export");

      expect(response.status).toBe(200);
      expect(response.body.user.email).toBe(DEV_USER.email);
      expect(response.body.settings.theme).toBe("gray");
      expect(response.body.projects).toEqual([]);
      expect(response.body.routines).toEqual([]);
      expect(response.body.routineChecks).toEqual([]);
      expect(response.body.tasks).toEqual([]);
      expect(response.text).not.toContain(victim.id);
      expect(response.text).not.toContain("Victim");
    });

    it("returns the current user's own settings", async () => {
      const response = await api.get("/me/settings");

      expect(response.body.theme).toBe("gray");
    });
  });

  describe("writing never changes another user's data", () => {
    for (const attempt of ATTEMPTS) {
      it(`cannot ${attempt.name}`, async () => {
        const before = await snapshotVictim(testDatabase.db);

        const response = await attempt.send(api);

        expect(response.status).toBe(attempt.status);
        expect(await snapshotVictim(testDatabase.db)).toEqual(before);
      });
    }
  });

  it("keeps the development user's own data separate", async () => {
    await api.post("/projects").send({ id: projectId, name: "Victim project" });

    const ownRows = await testDatabase.db
      .select()
      .from(projects)
      .where(eq(projects.userId, DEV_USER.id));

    expect(ownRows).toHaveLength(1);
    expect((await api.get("/projects")).body).toEqual([
      { id: projectId, name: "Victim project" },
    ]);
  });
});
