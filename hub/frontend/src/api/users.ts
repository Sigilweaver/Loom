/** User administration (admin/owner only). */

import type { Schemas } from "./schema";
import { request, requestVoid } from "./http";

export type CreateUserRequest = Schemas["CreateUserRequest"];

// The signed-in user's UserResponse in auth.ts, plus the admin-only fields
// (such as disabled_at) of the users routes.
type UserResponse = Schemas["app__api__v1__routes__users__UserResponse"];

/** A user as the admin users routes return it. */
export type AdminUser = UserResponse;

export type CreateUserResponse = UserResponse;

export type UserListResponse = Schemas["UserListResponse"];

export function createUser(data: CreateUserRequest): Promise<CreateUserResponse> {
  return request("/users", { method: "POST", json: data });
}

export function listUsers(): Promise<UserListResponse> {
  return request("/users");
}

export function getUser(userId: string): Promise<UserResponse> {
  return request(`/users/${userId}`);
}

export function updateUser(
  userId: string,
  data: Schemas["UpdateUserRequest"]
): Promise<UserResponse> {
  return request(`/users/${userId}`, { method: "PATCH", json: data });
}

export function deleteUser(userId: string): Promise<void> {
  return requestVoid(`/users/${userId}`, { method: "DELETE" });
}

/** Disable an account (signs it out everywhere) or enable it again. */
export function setUserDisabled(userId: string, disabled: boolean): Promise<UserResponse> {
  return updateUser(userId, { disabled });
}

/** End a sign-in lock left by repeated wrong passwords. */
export function unlockUser(userId: string): Promise<UserResponse> {
  return updateUser(userId, { unlock: true });
}

/** End every session of a user, signing them out on all devices. */
export function revokeUserSessions(userId: string): Promise<void> {
  return requestVoid(`/users/${userId}/sessions`, { method: "DELETE" });
}
