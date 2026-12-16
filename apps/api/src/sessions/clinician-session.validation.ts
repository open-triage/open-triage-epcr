import type { ChangePasswordCommand, CreateClinicianSessionCommand, ReauthenticateCommand } from "@open-triage/contracts";
import { BadRequestException } from "@nestjs/common";
import { MAX_PASSWORD_LENGTH } from "../identity/password.js";

export function validateCreateClinicianSession(input: unknown): CreateClinicianSessionCommand {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new BadRequestException("A username and password are required");
  }

  const { username, password } = input as Record<string, unknown>;
  if (typeof username !== "string" || !username.trim() || username.trim().length > 128 || username.includes("\0") ||
      typeof password !== "string" || !password || password.length > MAX_PASSWORD_LENGTH) {
    throw new BadRequestException("A username and password are required");
  }

  return { username: username.trim(), password };
}

export function validateReauthenticate(input: unknown, organizationAuthentication = false): ReauthenticateCommand {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((key) => !["currentPassword", "forcePersonalAuthentication"].includes(key))) {
    throw new BadRequestException("The current password is required");
  }
  const { currentPassword, forcePersonalAuthentication } = input as Record<string, unknown>;
  if (typeof currentPassword !== "string" || !organizationAuthentication && !currentPassword || currentPassword.length > MAX_PASSWORD_LENGTH ||
    forcePersonalAuthentication !== undefined && forcePersonalAuthentication !== true) {
    throw new BadRequestException("The current password is required");
  }
  return { currentPassword, ...(forcePersonalAuthentication === true ? { forcePersonalAuthentication: true as const } : {}) };
}

export function validateCredentialRotation(input: unknown): ChangePasswordCommand {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new BadRequestException("Current password, new password, and CSRF token are required");
  }
  const { currentPassword, newPassword, csrfToken } = input as Record<string, unknown>;
  if (typeof currentPassword !== "string" || typeof newPassword !== "string" || typeof csrfToken !== "string" ||
      !currentPassword || currentPassword.length > MAX_PASSWORD_LENGTH || !newPassword || !csrfToken) {
    throw new BadRequestException("Current password, new password, and CSRF token are required");
  }
  if (newPassword.length < 12 || newPassword.length > MAX_PASSWORD_LENGTH) {
    throw new BadRequestException("Passwords must contain between 12 and 1024 characters");
  }
  return { currentPassword, newPassword, csrfToken };
}
