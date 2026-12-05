import { describe, expect, it } from "vitest";
import { OAUTH_SCOPES } from "../src/constants/oauth.js";
import {
  buildRedirect,
  createCodeChallenge,
  isAllowedRedirectUri,
  parseScope,
  redirectUriMatches,
  verifyCodeVerifier,
} from "../src/lib/oauth.js";

describe("OAuth helpers", () => {
  it.each([
    ["https://claude.ai/api/mcp/auth_callback", true],
    ["http://localhost/callback", true],
    ["http://127.0.0.1:3118/callback", true],
    ["http://[::1]/callback", true],
    ["http://example.com/callback", false],
    ["https://claude.ai/callback#fragment", false],
    ["javascript:alert(1)", false],
    ["not a url", false],
  ])("allows %s as a redirect URI: %s", (uri, allowed) => {
    expect(isAllowedRedirectUri(uri)).toBe(allowed);
  });

  it("matches redirect URIs exactly, loopback ones on any port", () => {
    const claude = "https://claude.ai/api/mcp/auth_callback";

    expect(redirectUriMatches(claude, claude)).toBe(true);
    expect(redirectUriMatches(claude, `${claude}/`)).toBe(false);
    expect(
      redirectUriMatches(claude, "https://claude.ai:444/api/mcp/auth_callback"),
    ).toBe(false);
    expect(
      redirectUriMatches(
        "http://localhost/callback",
        "http://localhost:51234/callback",
      ),
    ).toBe(true);
    expect(
      redirectUriMatches(
        "http://127.0.0.1/callback",
        "http://127.0.0.1:8080/callback",
      ),
    ).toBe(true);
    expect(
      redirectUriMatches(
        "http://localhost/callback",
        "http://127.0.0.1:8080/callback",
      ),
    ).toBe(false);
    expect(
      redirectUriMatches(
        "http://localhost/callback",
        "http://localhost:8080/other",
      ),
    ).toBe(false);
  });

  it("parses scopes, dropping offline_access", () => {
    expect(parseScope(undefined)).toEqual(OAUTH_SCOPES);
    expect(parseScope("")).toEqual(OAUTH_SCOPES);
    expect(parseScope("offline_access")).toEqual(OAUTH_SCOPES);
    expect(parseScope("tasks:write tasks:read")).toEqual([
      "tasks:read",
      "tasks:write",
    ]);
    expect(parseScope("tasks:read admin")).toBeNull();
  });

  it("verifies S256 code verifiers", () => {
    // RFC 7636 appendix B.
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

    expect(createCodeChallenge(verifier)).toBe(challenge);
    expect(verifyCodeVerifier(verifier, challenge)).toBe(true);
    expect(verifyCodeVerifier(`${verifier}x`, challenge)).toBe(false);
    expect(verifyCodeVerifier("short", createCodeChallenge("short"))).toBe(
      false,
    );
    expect(verifyCodeVerifier(undefined, challenge)).toBe(false);
  });

  it("adds parameters to a redirect URI, skipping empty ones", () => {
    expect(
      buildRedirect("https://claude.ai/cb?x=1", {
        code: "abc",
        state: null,
        iss: "https://api.example.com",
      }),
    ).toBe(
      "https://claude.ai/cb?x=1&code=abc&iss=https%3A%2F%2Fapi.example.com",
    );
  });
});
