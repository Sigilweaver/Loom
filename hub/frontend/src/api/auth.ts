/** Authentication, first-run setup and the signed-in user's profile. */

import type { Schemas } from "./schema";
import { API_BASE, request, requestVoid } from "./http";

export type AuthStatusResponse = Schemas["AuthStatusResponse"];

// The web app always asks for a cookie session; callers do not choose.
export type LoginRequest = Omit<Schemas["LoginRequest"], "session_mode">;

export type UserResponse = Schemas["app__api__v1__routes__auth__UserResponse"];

/** `access_token` is always null for the web app: the session is an HttpOnly cookie. */
export type LoginResponse = Schemas["LoginResponse"];

export type RegisterRequest = Omit<Schemas["RegisterRequest"], "session_mode">;

// Register uses the same response format as login
export type RegisterResponse = LoginResponse;

export type MeResponse = UserResponse;

export type UpdateProfileRequest = Schemas["UpdateProfileRequest"];

/** One of the signed-in user's own sessions; `current` marks this one. */
export type OwnSession = Schemas["SessionResponse"];

/** A personal API token as listed: never the token itself. */
export type ApiToken = Schemas["ApiTokenResponse"];
export type CreateApiTokenRequest = Schemas["CreateApiTokenRequest"];
/** The one response that carries the token, right after it is created. */
export type CreatedApiToken = Schemas["CreatedApiTokenResponse"];

/** Whether the sign-in page offers single sign-on, and the button's words. */
export type OidcConfig = Schemas["OidcConfigResponse"];

/** Where the browser goes to sign in with single sign-on: a full page load, not a fetch. */
export const OIDC_LOGIN_PATH = `${API_BASE}/auth/oidc/login`;

export function getOidcConfig(): Promise<OidcConfig> {
  return request("/auth/oidc/config", { auth: false });
}

/** Check if any users exist (for first-run detection). */
export function getAuthStatus(): Promise<AuthStatusResponse> {
  return request("/auth/status", { auth: false });
}

/**
 * Login with username and password. The Hub answers with an HttpOnly session
 * cookie (and a CSRF cookie); no token is returned to script.
 */
export function login(data: LoginRequest): Promise<LoginResponse> {
  return request("/auth/login", {
    method: "POST",
    json: { ...data, session_mode: "cookie" },
    auth: false,
  });
}

/**
 * Register the first user (becomes owner), who is then signed in with a
 * session cookie. Called with admin auth it creates another user without
 * signing anyone in.
 */
export function register(data: RegisterRequest): Promise<RegisterResponse> {
  return request("/auth/register", { method: "POST", json: { ...data, session_mode: "cookie" } });
}

/** Logout (invalidate the session). */
export function logout(): Promise<void> {
  return requestVoid("/auth/logout", { method: "POST" });
}

/** Get the signed-in user. */
export function getMe(): Promise<MeResponse> {
  return request("/auth/me");
}

export function updateProfile(data: UpdateProfileRequest): Promise<UserResponse> {
  return request("/auth/me", { method: "PATCH", json: data });
}

/** The signed-in user's sessions that have not expired, most recently used first. */
export function listOwnSessions(): Promise<OwnSession[]> {
  return request("/auth/sessions");
}

/** End one of the signed-in user's other sessions. */
export function revokeOwnSession(sessionId: string): Promise<void> {
  return requestVoid(`/auth/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
}

/** End every session of the signed-in user except this one. */
export function revokeOtherSessions(): Promise<void> {
  return requestVoid("/auth/sessions", { method: "DELETE" });
}

/** The signed-in user's API tokens that have not expired, newest first. */
export function listApiTokens(): Promise<ApiToken[]> {
  return request("/auth/tokens");
}

/** Create an API token. The response is the only time the token is shown. */
export function createApiToken(data: CreateApiTokenRequest): Promise<CreatedApiToken> {
  return request("/auth/tokens", { method: "POST", json: data });
}

/** Revoke one of the signed-in user's API tokens. */
export function revokeApiToken(tokenId: string): Promise<void> {
  return requestVoid(`/auth/tokens/${encodeURIComponent(tokenId)}`, { method: "DELETE" });
}
