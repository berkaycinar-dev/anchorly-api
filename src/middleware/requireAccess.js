import {
  insufficientScopeError,
  sessionRequiredError,
} from "../lib/httpError.js";

const READ_METHODS = new Set(["GET", "HEAD"]);

export function isAccessTokenRequest(request) {
  return Boolean(request.user?.accessTokenId);
}

// Lets only signed-in sessions through: account, settings, sessions, export,
// import and token management are closed to personal access tokens.
export function requireSession(request, response, next) {
  if (isAccessTokenRequest(request)) {
    next(sessionRequiredError());
    return;
  }

  next();
}

// access: { read?: scope, write?: scope }, or null for session-only routes.
// Sessions may do everything; a personal access token needs the scope for
// the kind of request (GET/HEAD read, anything else write).
export function requireAccess(access) {
  if (!access) {
    return requireSession;
  }

  return function checkScope(request, response, next) {
    if (!isAccessTokenRequest(request)) {
      next();
      return;
    }

    const scope = READ_METHODS.has(request.method) ? access.read : access.write;

    if (!scope || !request.user.scopes.includes(scope)) {
      next(insufficientScopeError(scope));
      return;
    }

    next();
  };
}
