import SwaggerParser from "@apidevtools/swagger-parser";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "../src/docs/openapi.js";
import { createRateLimiters } from "../src/middleware/rateLimits.js";
import {
  authSessionResponse,
  bulkResultResponse,
  errorResponse,
  healthResponse,
  pingResponse,
  importResultResponse,
  projectResponse,
  routineCheckResponse,
  routineResponse,
  seriesStopResultResponse,
  settingsResponse,
  taskResponse,
} from "../src/docs/responseSchemas.js";
import { PUBLIC_ROUTERS, RESOURCE_ROUTERS } from "../src/routes/index.js";
import { signedInAs } from "./helpers/auth.js";
import { createTestApp } from "./helpers/app.js";
import { useTestDatabase } from "./helpers/database.js";

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];

function listImplementedOperations() {
  const operations = ["GET /health", "GET /ping"];

  for (const [mountPath, createRouter] of [
    ...PUBLIC_ROUTERS,
    ...RESOURCE_ROUTERS,
  ]) {
    const router = createRouter({
      db: null,
      requireAuth: () => {},
      limiters: createRateLimiters(),
      rejectBreachedPassword: () => () => {},
    });

    for (const layer of router.stack.filter((item) => item.route)) {
      const routePath = layer.route.path === "/" ? "" : layer.route.path;
      const openApiPath = `${mountPath}${routePath}`.replace(/:(\w+)/g, "{$1}");

      for (const method of Object.keys(layer.route.methods)) {
        operations.push(`${method.toUpperCase()} ${openApiPath}`);
      }
    }
  }

  return operations.sort();
}

function listDocumentedOperations(document) {
  return Object.entries(document.paths)
    .flatMap(([path, item]) =>
      HTTP_METHODS.filter((method) => item[method]).map(
        (method) => `${method.toUpperCase()} ${path}`,
      ),
    )
    .sort();
}

describe("OpenAPI document", () => {
  it("is a valid OpenAPI 3 document", async () => {
    await expect(
      SwaggerParser.validate(structuredClone(buildOpenApiDocument())),
    ).resolves.toBeDefined();
  });

  it("documents every route the API has, and nothing more", () => {
    expect(listDocumentedOperations(buildOpenApiDocument())).toEqual(
      listImplementedOperations(),
    );
  });

  it("asks for a bearer token everywhere except health and sign-in", () => {
    const document = buildOpenApiDocument();

    expect(document.components.securitySchemes.bearerAuth).toEqual({
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT",
    });

    for (const [path, item] of Object.entries(document.paths)) {
      const isPublic =
        path === "/health" ||
        path === "/ping" ||
        (path.startsWith("/auth/") &&
          !["/auth/logout", "/auth/resend-verification"].includes(path));

      for (const method of HTTP_METHODS.filter((name) => item[name])) {
        const operation = item[method];
        const label = `${method.toUpperCase()} ${path}`;

        expect(Boolean(operation.security), label).toBe(!isPublic);
        expect(Boolean(operation.responses[401]), label).toBe(
          !isPublic || ["/auth/login", "/auth/refresh"].includes(path),
        );
      }
    }
  });

  it("lists the client time header on every change to user data and nowhere else", () => {
    const document = buildOpenApiDocument();
    const withHeader = [];

    for (const [path, item] of Object.entries(document.paths)) {
      for (const method of HTTP_METHODS.filter((name) => item[name])) {
        const names = (item[method].parameters ?? []).map(
          (parameter) => parameter.name,
        );

        if (names.includes("X-Client-Time")) {
          withHeader.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }

    expect(withHeader.sort()).toEqual(
      [
        "PATCH /me/settings",
        "POST /projects",
        "PATCH /projects/{id}",
        "DELETE /projects/{id}",
        "POST /routines",
        "POST /routines/reorder",
        "PATCH /routines/{id}",
        "DELETE /routines/{id}",
        "PUT /routines/{id}/checks/{date}",
        "POST /tasks",
        "POST /tasks/reorder",
        "POST /tasks/bulk",
        "POST /tasks/series/{repeatGroupId}/stop",
        "PATCH /tasks/{id}",
        "DELETE /tasks/{id}",
      ].sort(),
    );
  });

  it("names the personal access token scope of every data operation", () => {
    const document = buildOpenApiDocument();
    const scopes = {};

    for (const [path, item] of Object.entries(document.paths)) {
      for (const method of HTTP_METHODS.filter((name) => item[name])) {
        const scope = item[method]["x-access-token-scope"];

        if (scope) {
          scopes[`${method.toUpperCase()} ${path}`] = scope;
        }
      }
    }

    expect(scopes).toMatchObject({
      "GET /projects": "projects:read",
      "POST /projects": "projects:write",
      "PATCH /projects/{id}": "projects:write",
      "DELETE /projects/{id}": "projects:write",
      "GET /routines": "routines:read",
      "GET /routines/checks": "routines:read",
      "POST /routines": "routines:write",
      "PATCH /routines/{id}": "routines:write",
      "DELETE /routines/{id}": "routines:write",
      "PUT /routines/{id}/checks/{date}": "routines:write",
      "POST /tasks": "tasks:write",
    });
    expect(
      Object.keys(scopes).filter(
        (operation) =>
          operation.includes(" /me") || operation.includes(" /import"),
      ),
    ).toEqual([]);
  });

  it("shows the real range of the access token lifetime", () => {
    const property =
      buildOpenApiDocument().components.schemas.AuthSession.properties
        .accessTokenExpiresIn;

    expect(property).toMatchObject({ minimum: 60, maximum: 3600 });
  });

  it("takes request bodies from the validation schemas", () => {
    const document = buildOpenApiDocument();
    const taskBody =
      document.paths["/tasks"].post.requestBody.content["application/json"]
        .schema;

    expect(taskBody.required).toEqual(["id", "title", "order"]);
    expect(taskBody.properties.title.maxLength).toBe(500);
    expect(taskBody.additionalProperties).toBe(false);
  });

  it("is served as JSON and as an interactive page", async () => {
    const app = createTestApp({ database: { ping: () => Promise.resolve() } });

    const json = await request(app).get("/openapi.json");
    const page = await request(app).get("/docs/");

    expect(json.status).toBe(200);
    expect(json.body.info.title).toBe("Anchorly API");
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toMatch(/text\/html/);
    expect(page.text).toContain("swagger-ui");
  });
});

describe("documented response shapes", () => {
  const testDatabase = useTestDatabase();
  let app;

  const projectId = "678e4529-fa35-432c-8baa-6a1298ba43f1";
  const routineId = "88444dfd-8be1-4578-956f-037a0b71e8b7";
  const taskId = "4cbd7450-6231-43eb-96a2-3be6d2b1d532";

  let api;

  beforeEach(async () => {
    app = createTestApp({ database: testDatabase.database });
    api = await signedInAs(app, testDatabase.db);
  });

  it("match what the API really sends", async () => {
    const health = await request(app).get("/health");
    const ping = await request(app).get("/ping");
    const settings = await api.get("/me/settings");
    const project = await api
      .post("/projects")
      .send({ id: projectId, name: "Portfolio" });
    const routine = await api
      .post("/routines")
      .send({ id: routineId, title: "Read" });
    const check = await api
      .put(`/routines/${routineId}/checks/2026-10-28`)
      .send({ checked: true });
    const checks = await api.get("/routines/checks");
    const task = await api.post("/tasks").send({
      id: taskId,
      title: "Write report",
      order: 0,
      projectId,
      date: "2026-10-28",
      repeat: "daily",
      repeatGroupId: "c0ffee00-0000-4000-8000-000000000001",
      steps: [
        {
          id: "a3f1c2d4-0000-4000-8000-000000000001",
          text: "Draft",
          done: false,
        },
      ],
    });
    const stopped = await api
      .post("/tasks/series/c0ffee00-0000-4000-8000-000000000001/stop")
      .send({ endDate: "2026-10-28" });
    const bulk = await api.post("/tasks/bulk").send({
      operations: [
        { type: "update", id: taskId, patch: { title: "Final report" } },
        { type: "delete", id: taskId },
      ],
    });
    const imported = await api.post("/import").send({
      projects: [{ id: "bbbbbbbb-0000-4000-8000-0000000000a1", name: "Imp" }],
    });
    const registration = await request(app).post("/auth/register").send({
      email: "shape@example.com",
      password: "long enough",
      acceptTerms: true,
    });
    const emailTaken = await request(app).post("/auth/register").send({
      email: "shape@example.com",
      password: "long enough",
      acceptTerms: true,
    });
    const login = await request(app)
      .post("/auth/login")
      .send({ email: "shape@example.com", password: "long enough" });
    const wrongPassword = await request(app)
      .post("/auth/login")
      .send({ email: "shape@example.com", password: "wrong password" });
    const notFound = await api.delete(`/tasks/${taskId}`);
    const invalid = await api.post("/projects").send({ name: "" });
    const unauthorized = await request(app).get("/tasks");

    expect(() => healthResponse.parse(health.body)).not.toThrow();
    expect(() => pingResponse.parse(ping.body)).not.toThrow();
    expect(() => settingsResponse.parse(settings.body)).not.toThrow();
    expect(() => projectResponse.parse(project.body)).not.toThrow();
    expect(() => routineResponse.parse(routine.body)).not.toThrow();
    expect(() => routineCheckResponse.parse(check.body)).not.toThrow();
    expect(() => routineCheckResponse.array().parse(checks.body)).not.toThrow();
    expect(() => taskResponse.parse(task.body)).not.toThrow();
    expect(() => bulkResultResponse.parse(bulk.body)).not.toThrow();
    expect(() => importResultResponse.parse(imported.body)).not.toThrow();
    expect(() => seriesStopResultResponse.parse(stopped.body)).not.toThrow();
    expect(() => authSessionResponse.parse(registration.body)).not.toThrow();
    expect(() => errorResponse.parse(emailTaken.body)).not.toThrow();
    expect(() => authSessionResponse.parse(login.body)).not.toThrow();
    expect(() => errorResponse.parse(wrongPassword.body)).not.toThrow();
    expect(() => errorResponse.parse(notFound.body)).not.toThrow();
    expect(() => errorResponse.parse(invalid.body)).not.toThrow();
    expect(invalid.body.error.details.length).toBeGreaterThan(0);
    expect(unauthorized.status).toBe(401);
    expect(() => errorResponse.parse(unauthorized.body)).not.toThrow();
  });
});
