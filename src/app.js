import express from "express";
import swaggerUi from "swagger-ui-express";
import { RATE_LIMITS } from "./constants/rateLimits.js";
import { buildOpenApiDocument } from "./docs/openapi.js";
import { createPwnedPasswordChecker } from "./lib/pwnedPasswords.js";
import { createPostgresRateLimitStore } from "./lib/rateLimitStore.js";
import {
  createErrorHandler,
  notFoundHandler,
} from "./middleware/errorHandlers.js";
import { readClientTime } from "./middleware/clientTime.js";
import { createRateLimiters } from "./middleware/rateLimits.js";
import { createBreachedPasswordGuard } from "./middleware/breachedPassword.js";
import { createRequestLogger } from "./middleware/requestLogger.js";
import { requireAccess } from "./middleware/requireAccess.js";
import { createRequireAuth } from "./middleware/requireAuth.js";
import { createSecurityHeaders } from "./middleware/securityHeaders.js";
import { PUBLIC_ROUTERS, RESOURCE_ROUTERS } from "./routes/index.js";
import { createMcpRouter } from "./routes/mcp.js";
import { createOAuthRouter } from "./routes/oauth.js";

export function createApp({
  database,
  logger = console,
  logRequests = false,
  auth,
  mailer,
  appUrl,
  oauth = null,
  internalApiUrl = null,
  fetch: fetchImpl = globalThis.fetch,
  rateLimits = RATE_LIMITS,
  trustProxy = 0,
  isPasswordBreached = createPwnedPasswordChecker({ logger }),
  runInBackground = (task) => {
    task().catch((error) => logger.error(error));
  },
}) {
  if (!auth?.jwtSecret) {
    throw new Error("createApp needs the auth settings (see loadAuthConfig)");
  }

  if (!mailer || !appUrl) {
    throw new Error(
      "createApp needs a mailer and the app url (see loadMailConfig)",
    );
  }

  const app = express();
  const limiters = createRateLimiters(rateLimits, {
    createStore: (name) =>
      createPostgresRateLimitStore({ db: database.db, prefix: name }),
  });
  const requireAuth = createRequireAuth({
    db: database.db,
    auth,
    accessTokenLimiter: limiters.accessTokenAuth,
  });
  const rejectBreachedPassword =
    createBreachedPasswordGuard(isPasswordBreached);
  const openApiDocument = buildOpenApiDocument();

  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy > 0 ? trustProxy : false);
  app.use(createSecurityHeaders());

  if (logRequests) {
    app.use(createRequestLogger({ logger }));
  }

  const defaultJsonParser = express.json({ limit: "100kb" });

  app.use((request, response, next) => {
    if (request.path === "/import") {
      next();
      return;
    }

    defaultJsonParser(request, response, next);
  });

  app.get("/ping", (request, response) => {
    response.json({ status: "ok" });
  });

  app.get("/health", async (request, response) => {
    try {
      await database.ping();
      response.json({ status: "ok", database: "ok" });
    } catch {
      response.status(503).json({ status: "error", database: "unreachable" });
    }
  });

  app.get("/openapi.json", (request, response) => {
    response.json(openApiDocument);
  });
  app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));

  // OAuth 2.1 authorization server and the remote MCP endpoint (/mcp) it
  // protects; off unless configured (see loadOAuthConfig).
  if (oauth) {
    app.use(
      createOAuthRouter({
        db: database.db,
        auth,
        oauth,
        appUrl,
        requireAuth,
        limiters,
        fetch: fetchImpl,
      }),
    );
    app.use(
      createMcpRouter({
        db: database.db,
        oauth,
        internalApiUrl,
        logger,
      }),
    );
  }

  for (const [path, createRouter] of PUBLIC_ROUTERS) {
    app.use(
      path,
      createRouter({
        db: database.db,
        auth,
        requireAuth,
        mailer,
        appUrl,
        logger,
        limiters,
        rejectBreachedPassword,
        runInBackground,
      }),
    );
  }

  for (const [path, createRouter, access] of RESOURCE_ROUTERS) {
    app.use(
      path,
      requireAuth,
      requireAccess(access),
      limiters.api,
      readClientTime(),
      createRouter({
        db: database.db,
        auth,
        mailer,
        appUrl,
        logger,
        limiters,
        rejectBreachedPassword,
      }),
    );
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler({ logger }));

  return app;
}
