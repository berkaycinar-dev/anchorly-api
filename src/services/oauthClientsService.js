import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  OAUTH_CIMD_CACHE_MS,
  OAUTH_CIMD_MAX_BYTES,
  OAUTH_CIMD_TIMEOUT_MS,
  OAUTH_MAX_REDIRECT_URIS,
} from "../constants/oauth.js";
import { oauthClients } from "../db/schema/index.js";
import { OAuthError, isAllowedRedirectUri } from "../lib/oauth.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const metadataDocumentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(100).optional(),
  redirect_uris: z
    .array(z.string().refine(isAllowedRedirectUri))
    .min(1)
    .max(OAUTH_MAX_REDIRECT_URIS),
  token_endpoint_auth_method: z.literal("none").optional(),
});

function toClient(row) {
  return {
    clientId: row.id,
    clientName: row.clientName ?? null,
    redirectUris: row.redirectUris,
    kind: "registered",
  };
}

export async function registerClient(db, { clientName, redirectUris }) {
  const [row] = await db
    .insert(oauthClients)
    .values({ clientName: clientName ?? null, redirectUris })
    .returning();

  return { ...toClient(row), createdAt: row.createdAt };
}

export function isMetadataDocumentClientId(clientId, allowedHosts) {
  let url;

  try {
    url = new URL(clientId);
  } catch {
    return false;
  }

  return (
    url.protocol === "https:" &&
    url.pathname !== "/" &&
    !url.hash &&
    !url.username &&
    !url.password &&
    allowedHosts.includes(url.hostname.toLowerCase())
  );
}

async function readLimitedText(response, maxBytes) {
  const declared = Number(response.headers.get("content-length"));

  if (declared > maxBytes) {
    throw new Error("metadata document is too large");
  }

  const text = await response.text();

  if (Buffer.byteLength(text) > maxBytes) {
    throw new Error("metadata document is too large");
  }

  return text;
}

// Client ID Metadata Documents: the client_id is an https URL on an allowed
// host, and the document it serves lists the client's redirect URIs.
export function createMetadataDocumentResolver({
  fetch: fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const cache = new Map();

  return async function resolve(clientId) {
    const cached = cache.get(clientId);

    if (cached && cached.expiresAt > now()) {
      return cached.client;
    }

    let document;

    try {
      const response = await fetchImpl(clientId, {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(OAUTH_CIMD_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`metadata document answered ${response.status}`);
      }

      document = JSON.parse(
        await readLimitedText(response, OAUTH_CIMD_MAX_BYTES),
      );
    } catch {
      return null;
    }

    const parsed = metadataDocumentSchema.safeParse(document);

    if (!parsed.success || parsed.data.client_id !== clientId) {
      return null;
    }

    const client = {
      clientId,
      // The document's name is self-asserted; people see the host.
      clientName: new URL(clientId).hostname,
      redirectUris: parsed.data.redirect_uris,
      kind: "metadataDocument",
    };

    cache.set(clientId, { client, expiresAt: now() + OAUTH_CIMD_CACHE_MS });

    if (cache.size > 100) {
      cache.delete(cache.keys().next().value);
    }

    return client;
  };
}

export async function findClient(
  db,
  clientId,
  { cimdHosts, resolveMetadataDocument },
) {
  if (typeof clientId !== "string" || !clientId) {
    return null;
  }

  if (UUID_PATTERN.test(clientId)) {
    const [row] = await db
      .select()
      .from(oauthClients)
      .where(eq(oauthClients.id, clientId));

    return row ? toClient(row) : null;
  }

  if (isMetadataDocumentClientId(clientId, cimdHosts)) {
    return resolveMetadataDocument(clientId);
  }

  return null;
}

export async function requireClient(db, clientId, options) {
  const client = await findClient(db, clientId, options);

  if (!client) {
    throw new OAuthError("invalid_client", "Unknown client", 401);
  }

  return client;
}
