import { AsyncLocalStorage } from "node:async_hooks";
import { BadRequestException } from "@nestjs/common";

export const agencyRequest = new AsyncLocalStorage<{ origin: string; organizationId?: string; installationCredential?: string; androidVersion?: string; legacyAndroid?: boolean }>();

/** Ignore forwarded-host headers: the configured edge must preserve Host. */
export function browserOrigin(request: { protocol?: string; headers: { origin?: string; host?: string; cookie?: string; "x-organization-id"?: string; "x-opentriage-android-version"?: string; "user-agent"?: string } }): string {
  const value = request.headers.origin ?? `${request.protocol ?? "http"}://${request.headers.host ?? ""}`;
  try {
    const url = new URL(value);
    if (request.headers.origin !== undefined && request.headers.origin !== url.origin ||
        !["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) throw new Error();
    return url.origin.toLowerCase();
  } catch { throw new BadRequestException("A valid application origin is required"); }
}
