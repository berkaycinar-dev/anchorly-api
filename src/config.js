import { existsSync } from "node:fs";
import { z } from "zod";
import { DEFAULT_OAUTH_CIMD_HOSTS } from "./constants/oauth.js";
import { LOG_LEVELS } from "./lib/logger.js";

// NODE_ENV=production turns on extra checks: the server refuses to start with
// settings that are only safe on a developer's machine. Development and tests
// are not affected.
export function isProduction(environment = process.env) {
  return environment.NODE_ENV?.trim() === "production";
}

// Words that show a secret was copied from an example or typed by hand. Kept
// to six or more letters so a random value is very unlikely to contain one.
const WEAK_SECRET_WORDS = [
  "change_me",
  "changeme",
  "placeholder",
  "example",
  "secret",
  "password",
  "default",
  "anchorly",
  "development",
];
const MIN_PRODUCTION_SECRET_CHARACTERS = 16;

function weakSecretReason(secret) {
  const lower = secret.toLowerCase();
  const word = WEAK_SECRET_WORDS.find((candidate) => lower.includes(candidate));

  if (word) {
    return `JWT_SECRET contains "${word}"; use a random value in production`;
  }

  if (new Set(secret).size < MIN_PRODUCTION_SECRET_CHARACTERS) {
    return `JWT_SECRET uses fewer than ${MIN_PRODUCTION_SECRET_CHARACTERS} different characters; use a random value in production`;
  }

  return null;
}

const environmentSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  TRUST_PROXY: z
    .string()
    .trim()
    .regex(
      /^[0-5]?$/,
      "TRUST_PROXY must be empty or the number of proxies in front of the API (0-5)",
    )
    .default("")
    .transform((value) => Number(value)),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
});

export function loadConfig(environment = process.env) {
  const result = environmentSchema.safeParse(environment);

  if (!result.success) {
    throw new Error(
      `Invalid environment variables:\n${z.prettifyError(result.error)}`,
    );
  }

  return {
    port: result.data.PORT,
    databaseUrl: result.data.DATABASE_URL,
    trustProxy: result.data.TRUST_PROXY,
    logLevel: result.data.LOG_LEVEL,
  };
}

const authEnvironmentSchema = z
  .object({
    JWT_SECRET: z
      .string()
      .min(32, "JWT_SECRET must be at least 32 characters long")
      .refine((value) => !value.includes("change_me"), {
        message: "JWT_SECRET still contains the placeholder value",
      }),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(3600)
      .default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    AUTH_COOKIE_PATH: z
      .string()
      .regex(/^\/[A-Za-z0-9/_-]*$/, "AUTH_COOKIE_PATH must start with /")
      .default("/auth"),
    AUTH_COOKIE_SECURE: z.stringbool().default(true),
    NODE_ENV: z.string().optional(),
  })
  .superRefine((environment, context) => {
    if (!isProduction(environment)) {
      return;
    }

    const reason = weakSecretReason(environment.JWT_SECRET);

    if (reason) {
      context.addIssue({
        code: "custom",
        path: ["JWT_SECRET"],
        message: reason,
      });
    }

    if (environment.AUTH_COOKIE_SECURE !== true) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_COOKIE_SECURE"],
        message:
          "AUTH_COOKIE_SECURE must be true in production, so the refresh cookie travels only over HTTPS",
      });
    }
  });

export function loadAuthConfig(environment = process.env) {
  const result = authEnvironmentSchema.safeParse(environment);

  if (!result.success) {
    throw new Error(
      `Invalid environment variables:\n${z.prettifyError(result.error)}`,
    );
  }

  return {
    jwtSecret: result.data.JWT_SECRET,
    accessTokenTtlSeconds: result.data.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlDays: result.data.REFRESH_TOKEN_TTL_DAYS,
    cookiePath: result.data.AUTH_COOKIE_PATH,
    cookieSecure: result.data.AUTH_COOKIE_SECURE,
  };
}

const mailEnvironmentSchema = z
  .object({
    MAIL_PROVIDER: z.enum(["console", "resend"]).default("console"),
    MAIL_FROM: z.string().min(3).default("Anchorly <no-reply@anchorly.local>"),
    RESEND_API_KEY: z
      .string()
      .optional()
      .transform((value) => value?.trim() || undefined),
    APP_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:5173"),
    NODE_ENV: z.string().optional(),
  })
  .refine(
    (environment) =>
      environment.MAIL_PROVIDER !== "resend" || environment.RESEND_API_KEY,
    {
      message: "RESEND_API_KEY is required when MAIL_PROVIDER is resend",
      path: ["RESEND_API_KEY"],
    },
  )
  .superRefine((environment, context) => {
    if (!isProduction(environment)) {
      return;
    }

    if (environment.MAIL_PROVIDER === "console") {
      context.addIssue({
        code: "custom",
        path: ["MAIL_PROVIDER"],
        message:
          "MAIL_PROVIDER=console only prints emails; set MAIL_PROVIDER=resend in production",
      });
    }

    if (!environment.APP_URL.startsWith("https://")) {
      context.addIssue({
        code: "custom",
        path: ["APP_URL"],
        message:
          "APP_URL must be an https address in production (the default points to localhost)",
      });
    }
  });

export function loadMailConfig(environment = process.env) {
  const result = mailEnvironmentSchema.safeParse(environment);

  if (!result.success) {
    throw new Error(
      `Invalid environment variables:\n${z.prettifyError(result.error)}`,
    );
  }

  return {
    provider: result.data.MAIL_PROVIDER,
    from: result.data.MAIL_FROM,
    resendApiKey: result.data.RESEND_API_KEY ?? null,
    appUrl: result.data.APP_URL.replace(/\/+$/, ""),
  };
}

const optionalPublicUrl = (name) =>
  z.preprocess(
    (value) => value || undefined,
    z
      .url({
        protocol: /^https?$/,
        error: `${name} must be an http(s) address`,
      })
      .refine((value) => !value.includes("#"), {
        message: `${name} must not contain a fragment`,
      })
      .transform((value) => value.replace(/\/+$/, ""))
      .optional(),
  );

const oauthEnvironmentSchema = z.object({
  OAUTH_ISSUER: optionalPublicUrl("OAUTH_ISSUER"),
  OAUTH_CIMD_HOSTS: z
    .string()
    .optional()
    .transform((value) =>
      value === undefined
        ? DEFAULT_OAUTH_CIMD_HOSTS
        : value
            .split(",")
            .map((host) => host.trim().toLowerCase())
            .filter(Boolean),
    ),
});

// OAuth and the remote MCP endpoint (Claude custom connectors) are on only
// when this API's public address is set. It is the OAuth issuer, and
// <address>/mcp is the protected resource.
export function loadOAuthConfig(environment = process.env) {
  const result = oauthEnvironmentSchema.safeParse(environment);

  if (!result.success) {
    throw new Error(
      `Invalid environment variables:\n${z.prettifyError(result.error)}`,
    );
  }

  const { OAUTH_ISSUER, OAUTH_CIMD_HOSTS } = result.data;

  if (!OAUTH_ISSUER) {
    return null;
  }

  return {
    issuer: OAUTH_ISSUER,
    resource: `${OAUTH_ISSUER}/mcp`,
    cimdHosts: OAUTH_CIMD_HOSTS,
  };
}

export function loadEnvFile(path = ".env") {
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
}
