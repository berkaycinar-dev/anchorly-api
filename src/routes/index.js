import { createAccessTokensRouter } from "./accessTokens.js";
import { createAccountRouter } from "./account.js";
import { createAuthRouter } from "./auth.js";
import { createConnectionsRouter } from "./connections.js";
import { createImportRouter } from "./import.js";
import { createProjectsRouter } from "./projects.js";
import { createRoutinesRouter } from "./routines.js";
import { createSettingsRouter } from "./settings.js";
import { createTasksRouter } from "./tasks.js";

export const PUBLIC_ROUTERS = [["/auth", createAuthRouter]];

// [path, router factory, access]. access lists the personal access token
// scope for reading and writing; null means only signed-in sessions.
export const RESOURCE_ROUTERS = [
  ["/me/settings", createSettingsRouter, null],
  ["/me/tokens", createAccessTokensRouter, null],
  ["/me/connections", createConnectionsRouter, null],
  ["/import", createImportRouter, null],
  [
    "/projects",
    createProjectsRouter,
    { read: "projects:read", write: "projects:write" },
  ],
  [
    "/routines",
    createRoutinesRouter,
    { read: "routines:read", write: "routines:write" },
  ],
  ["/tasks", createTasksRouter, { read: "tasks:read", write: "tasks:write" }],
  ["/me", createAccountRouter, null],
];
