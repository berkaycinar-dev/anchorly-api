import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  isProduction,
  loadAuthConfig,
  loadConfig,
  loadMailConfig,
  loadOAuthConfig,
} from "../src/config.js";

const validEnvironment = {
  DATABASE_URL: "postgres://anchorly:secret@localhost:5432/anchorly_dev",
};

describe("loadConfig", () => {
  it("returns the database url and the default port", () => {
    expect(loadConfig(validEnvironment)).toEqual({
      port: 3000,
      databaseUrl: validEnvironment.DATABASE_URL,
      trustProxy: 0,
      logLevel: "info",
    });
  });

  it("reads the log level and rejects unknown ones", () => {
    expect(
      loadConfig({ ...validEnvironment, LOG_LEVEL: "debug" }).logLevel,
    ).toBe("debug");
    expect(
      loadConfig({ ...validEnvironment, LOG_LEVEL: "silent" }).logLevel,
    ).toBe("silent");
    expect(() =>
      loadConfig({ ...validEnvironment, LOG_LEVEL: "verbose" }),
    ).toThrow(/LOG_LEVEL/);
  });

  it("reads the number of trusted proxies", () => {
    expect(
      loadConfig({ ...validEnvironment, TRUST_PROXY: "1" }).trustProxy,
    ).toBe(1);
    expect(
      loadConfig({ ...validEnvironment, TRUST_PROXY: " 2 " }).trustProxy,
    ).toBe(2);
  });

  it("turns proxy trust off for the empty line from the example file", () => {
    expect(
      loadConfig({ ...validEnvironment, TRUST_PROXY: "" }).trustProxy,
    ).toBe(0);
    expect(
      loadConfig({ ...validEnvironment, TRUST_PROXY: "0" }).trustProxy,
    ).toBe(0);
  });

  it("rejects proxy settings that would trust any client", () => {
    for (const value of [
      "true",
      "loopback",
      "10.0.0.1",
      "-1",
      "1.5",
      "6",
      "10",
    ]) {
      expect(
        () => loadConfig({ ...validEnvironment, TRUST_PROXY: value }),
        value,
      ).toThrow(/TRUST_PROXY/);
    }
  });

  it("converts the port from text to a number", () => {
    const config = loadConfig({ ...validEnvironment, PORT: "4000" });

    expect(config.port).toBe(4000);
  });

  it("accepts the postgresql protocol", () => {
    const databaseUrl = "postgresql://anchorly@localhost/anchorly_dev";

    expect(loadConfig({ DATABASE_URL: databaseUrl }).databaseUrl).toBe(
      databaseUrl,
    );
  });

  it("rejects a missing database url", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it("rejects a database url for another database system", () => {
    expect(() =>
      loadConfig({ DATABASE_URL: "mysql://root@localhost:3306/anchorly" }),
    ).toThrow(/DATABASE_URL/);
  });

  it("rejects a port that is not a valid number", () => {
    expect(() => loadConfig({ ...validEnvironment, PORT: "abc" })).toThrow(
      /PORT/,
    );
    expect(() => loadConfig({ ...validEnvironment, PORT: "70000" })).toThrow(
      /PORT/,
    );
  });
});

describe("loadAuthConfig", () => {
  const jwtSecret = "a-random-secret-that-is-long-enough-42";

  it("returns the secret and the default token lifetimes", () => {
    expect(loadAuthConfig({ JWT_SECRET: jwtSecret })).toEqual({
      jwtSecret,
      accessTokenTtlSeconds: 900,
      refreshTokenTtlDays: 30,
      cookiePath: "/auth",
      cookieSecure: true,
    });
  });

  it("reads the refresh cookie path and secure flag", () => {
    const config = loadAuthConfig({
      JWT_SECRET: jwtSecret,
      AUTH_COOKIE_PATH: "/api/auth",
      AUTH_COOKIE_SECURE: "false",
    });

    expect(config.cookiePath).toBe("/api/auth");
    expect(config.cookieSecure).toBe(false);
  });

  it("rejects a cookie path without a leading slash or an unclear flag", () => {
    expect(() =>
      loadAuthConfig({ JWT_SECRET: jwtSecret, AUTH_COOKIE_PATH: "auth" }),
    ).toThrow(/AUTH_COOKIE_PATH/);
    expect(() =>
      loadAuthConfig({ JWT_SECRET: jwtSecret, AUTH_COOKIE_SECURE: "maybe" }),
    ).toThrow(/AUTH_COOKIE_SECURE/);
  });

  it("converts the token lifetimes from text to numbers", () => {
    const config = loadAuthConfig({
      JWT_SECRET: jwtSecret,
      ACCESS_TOKEN_TTL_SECONDS: "300",
      REFRESH_TOKEN_TTL_DAYS: "7",
    });

    expect(config.accessTokenTtlSeconds).toBe(300);
    expect(config.refreshTokenTtlDays).toBe(7);
  });

  it("rejects a missing or short secret", () => {
    expect(() => loadAuthConfig({})).toThrow(/JWT_SECRET/);
    expect(() => loadAuthConfig({ JWT_SECRET: "x".repeat(31) })).toThrow(
      /at least 32 characters/,
    );
  });

  it("rejects the placeholder secret from the example file", () => {
    expect(() =>
      loadAuthConfig({
        JWT_SECRET: "change_me_to_a_random_string_of_at_least_32_characters",
      }),
    ).toThrow(/placeholder/);
  });

  it("rejects token lifetimes outside the allowed range", () => {
    expect(() =>
      loadAuthConfig({ JWT_SECRET: jwtSecret, ACCESS_TOKEN_TTL_SECONDS: "30" }),
    ).toThrow(/ACCESS_TOKEN_TTL_SECONDS/);
    expect(() =>
      loadAuthConfig({ JWT_SECRET: jwtSecret, REFRESH_TOKEN_TTL_DAYS: "365" }),
    ).toThrow(/REFRESH_TOKEN_TTL_DAYS/);
  });

  it("does not require the auth settings for loading the database config", () => {
    expect(() => loadConfig(validEnvironment)).not.toThrow();
  });
});

describe("loadMailConfig", () => {
  it("prints emails to the console and links to the local frontend by default", () => {
    expect(loadMailConfig({})).toEqual({
      provider: "console",
      from: "Anchorly <no-reply@anchorly.local>",
      resendApiKey: null,
      appUrl: "http://localhost:5173",
    });
  });

  it("reads the Resend settings and drops a trailing slash from the app url", () => {
    const config = loadMailConfig({
      MAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_secret",
      MAIL_FROM: "Anchorly <no-reply@anchorly.app>",
      APP_URL: "https://anchorly.app/",
    });

    expect(config).toEqual({
      provider: "resend",
      from: "Anchorly <no-reply@anchorly.app>",
      resendApiKey: "re_secret",
      appUrl: "https://anchorly.app",
    });
  });

  it("requires a Resend key when Resend is chosen, even if the line is empty", () => {
    expect(() => loadMailConfig({ MAIL_PROVIDER: "resend" })).toThrow(
      /RESEND_API_KEY/,
    );
    expect(() =>
      loadMailConfig({ MAIL_PROVIDER: "resend", RESEND_API_KEY: "  " }),
    ).toThrow(/RESEND_API_KEY/);
  });

  it("accepts the empty key line from the example file when printing to the console", () => {
    expect(loadMailConfig({ RESEND_API_KEY: "" }).resendApiKey).toBeNull();
  });

  it("rejects an unknown provider or an app url that is not http", () => {
    expect(() => loadMailConfig({ MAIL_PROVIDER: "smtp" })).toThrow(
      /MAIL_PROVIDER/,
    );
    expect(() => loadMailConfig({ APP_URL: "javascript:alert(1)" })).toThrow(
      /APP_URL/,
    );
  });
});

describe("loadOAuthConfig", () => {
  it("is off until the issuer is set", () => {
    expect(loadOAuthConfig({})).toBeNull();
    expect(loadOAuthConfig({ OAUTH_ISSUER: "" })).toBeNull();
  });

  it("serves the MCP resource under the issuer", () => {
    expect(
      loadOAuthConfig({ OAUTH_ISSUER: "https://api.example.com/" }),
    ).toEqual({
      issuer: "https://api.example.com",
      resource: "https://api.example.com/mcp",
      cimdHosts: ["claude.ai"],
    });
  });

  it("reads the metadata document hosts", () => {
    const issuer = { OAUTH_ISSUER: "https://api.example.com" };

    expect(
      loadOAuthConfig({
        ...issuer,
        OAUTH_CIMD_HOSTS: " Claude.ai, example.org ,",
      }).cimdHosts,
    ).toEqual(["claude.ai", "example.org"]);
    expect(
      loadOAuthConfig({ ...issuer, OAUTH_CIMD_HOSTS: "" }).cimdHosts,
    ).toEqual([]);
  });

  it("rejects an issuer that is not http(s) or carries a fragment", () => {
    expect(() =>
      loadOAuthConfig({ OAUTH_ISSUER: "ftp://api.example.com" }),
    ).toThrow(/OAUTH_ISSUER/);
    expect(() =>
      loadOAuthConfig({ OAUTH_ISSUER: "https://api.example.com#x" }),
    ).toThrow(/OAUTH_ISSUER/);
  });
});

describe("production checks", () => {
  const randomSecret = "q8Vt3LzR1mXc7NwP0bYh5KfJ2sGd9AeU4oIi6Ty";
  const safeEnvironment = {
    NODE_ENV: "production",
    JWT_SECRET: randomSecret,
    AUTH_COOKIE_SECURE: "true",
    MAIL_PROVIDER: "resend",
    RESEND_API_KEY: "re_key",
    APP_URL: "https://anchorly.example.com",
  };

  it("knows production only from NODE_ENV=production", () => {
    expect(isProduction({ NODE_ENV: "production" })).toBe(true);
    expect(isProduction({ NODE_ENV: " production " })).toBe(true);
    expect(isProduction({ NODE_ENV: "development" })).toBe(false);
    expect(isProduction({ NODE_ENV: "test" })).toBe(false);
    expect(isProduction({})).toBe(false);
  });

  it("accepts safe production settings", () => {
    expect(loadAuthConfig(safeEnvironment).cookieSecure).toBe(true);
    expect(loadMailConfig(safeEnvironment)).toMatchObject({
      provider: "resend",
      appUrl: "https://anchorly.example.com",
    });
  });

  it("refuses an insecure refresh cookie in production", () => {
    expect(() =>
      loadAuthConfig({ ...safeEnvironment, AUTH_COOKIE_SECURE: "false" }),
    ).toThrow(/AUTH_COOKIE_SECURE must be true in production/);
  });

  it("refuses weak or default secrets in production", () => {
    for (const secret of [
      "x".repeat(32),
      "abababababababababababababababab",
      "my-very-long-production-secret-value-1234",
      "Anchorly-2026-really-long-key-for-tokens",
      "PASSWORD_password_PASSWORD_password_1234",
    ]) {
      expect(
        () => loadAuthConfig({ ...safeEnvironment, JWT_SECRET: secret }),
        secret,
      ).toThrow(/JWT_SECRET/);
    }
  });

  it("still refuses short and placeholder secrets in production", () => {
    expect(() =>
      loadAuthConfig({ ...safeEnvironment, JWT_SECRET: "x".repeat(31) }),
    ).toThrow(/at least 32 characters/);
    expect(() =>
      loadAuthConfig({
        ...safeEnvironment,
        JWT_SECRET: "change_me_to_a_random_string_of_at_least_32_characters",
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it("refuses the console mailer in production", () => {
    expect(() =>
      loadMailConfig({ ...safeEnvironment, MAIL_PROVIDER: "console" }),
    ).toThrow(/MAIL_PROVIDER=console only prints emails/);
    expect(() =>
      loadMailConfig({
        NODE_ENV: "production",
        APP_URL: "https://anchorly.example.com",
      }),
    ).toThrow(/MAIL_PROVIDER/);
  });

  it("refuses an app url that is not https in production", () => {
    expect(() =>
      loadMailConfig({ ...safeEnvironment, APP_URL: "http://anchorly.app" }),
    ).toThrow(/APP_URL must be an https address in production/);
    expect(() =>
      loadMailConfig({ ...safeEnvironment, APP_URL: undefined }),
    ).toThrow(/APP_URL/);
  });

  it("names every unsafe setting at once", () => {
    let message = "";

    try {
      loadMailConfig({ NODE_ENV: "production" });
    } catch (error) {
      message = error.message;
    }

    expect(message).toMatch(/MAIL_PROVIDER/);
    expect(message).toMatch(/APP_URL/);
  });

  it("keeps the development defaults outside production", () => {
    for (const NODE_ENV of [undefined, "development", "test"]) {
      expect(
        loadAuthConfig({
          NODE_ENV,
          JWT_SECRET: "x".repeat(32),
          AUTH_COOKIE_SECURE: "false",
        }).cookieSecure,
      ).toBe(false);
      expect(loadMailConfig({ NODE_ENV }).provider).toBe("console");
    }
  });
});

describe("seed script", () => {
  it("refuses to add the development user in production", () => {
    const result = spawnSync(process.execPath, ["scripts/seed.js"], {
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: "postgres://nobody@127.0.0.1:1/never_used",
      },
      encoding: "utf8",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(
      /Refusing to seed the development user in production/,
    );
    expect(result.stdout).not.toMatch(/Development user ready/);
  });
});
