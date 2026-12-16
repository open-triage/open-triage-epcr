import { expectedApiUrl } from "./helpers/api-url";
import assert from "node:assert/strict";
import test from "node:test";
import type { ClinicianSession } from "@open-triage/contracts";
import {
  CLINICIAN_SESSION_STORAGE_KEY,
  CLINICIAN_REAUTHENTICATED_EVENT,
  authenticateRestartedClinicianSession,
  clearClinicianSession,
  rotateClinicianCredential,
  createClinicianSession,
  endClinicianSession,
  loadClinicianSession,
  reauthenticateClinicianSession,
  sessionIsActive,
  storeClinicianSession
} from "../app/clinician-session";

test("successful reauthentication resumes all recovery gates, while a rejected password does not", async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalFetch = globalThis.fetch;
  const originalMode = process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
  const events = new EventTarget();
  let notifications = 0;
  events.addEventListener(CLINICIAN_REAUTHENTICATED_EVENT, () => { notifications++; });
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(events, { localStorage: memoryStorage() }) });
  delete process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
  try {
    globalThis.fetch = async () => new Response(null, { status: 401 });
    await assert.rejects(reauthenticateClinicianSession("rejected", "csrf"));
    assert.equal(notifications, 0);
    const result = { reauthenticatedUntil: "2099-01-01T00:00:00Z" };
    globalThis.fetch = async () => Response.json(result);
    assert.deepEqual(await reauthenticateClinicianSession("accepted", "csrf"), result);
    assert.equal(notifications, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (originalMode === undefined) delete process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
    else process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION = originalMode;
  }
});

const session: ClinicianSession = {
  csrfToken: "csrf-proof",
  user: { id: "user-id", displayName: "Synthetic Clinician" },
  organization: { id: "organization-id", name: "OpenTriage Synthetic EMS" },
  startedAt: "2026-09-03T08:00:00.000Z",
  expiresAt: "2026-09-03T22:00:00.000Z"
};

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key)
  };
}

test("stored clinician sessions remain active only before their fixed deadline", () => {
  const storage = memoryStorage();
  storeClinicianSession(storage, session);
  assert.equal(sessionIsActive(session, new Date("2026-09-03T21:59:59.999Z")), true);
  assert.deepEqual(loadClinicianSession(storage, new Date("2026-09-03T21:59:59.999Z")), session);
  assert.equal(loadClinicianSession(storage, new Date(session.expiresAt)), null);
  assert.equal(storage.getItem(CLINICIAN_SESSION_STORAGE_KEY), null);
});

test("browser restart trusts only a matching authenticated server identity", async () => {
  const originalFetch = globalThis.fetch;
  const originalLocalDemo = process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
  delete process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
  const stored = { ...session, accessToken: undefined, csrfToken: "persisted-csrf", user: { ...session.user, displayName: "Stale label" } };
  try {
    globalThis.fetch = async () => Response.json({ ...session, accessToken: undefined, csrfToken: undefined,
      user: { ...session.user, displayName: "Server label" } });
    const authenticated = await authenticateRestartedClinicianSession(stored);
    assert.equal(authenticated?.user.displayName, "Server label");
    assert.equal(authenticated?.csrfToken, "persisted-csrf");

    globalThis.fetch = async () => Response.json({ ...session, user: { id: "other-user", displayName: "Other" } });
    assert.equal(await authenticateRestartedClinicianSession(stored), null);
    globalThis.fetch = async () => new Response(null, { status: 401 });
    assert.equal(await authenticateRestartedClinicianSession(stored), null);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalLocalDemo === undefined) delete process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
    else process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION = originalLocalDemo;
  }
});

test("cookie-backed sessions remain valid without an access token", () => {
  const storage = memoryStorage();
  const extra = {...session, accessToken:"bearer", sessionToken:"secret", password:"secret",
    user:{...session.user, passwordHash:"secret"}};
  storeClinicianSession(storage, extra);

  assert.deepEqual(loadClinicianSession(storage, new Date("2026-09-03T21:00:00.000Z")), session);
});

test("only the static demonstration persists a session with an access token and no CSRF", () => {
  const storage = memoryStorage(), previous = process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
  const {csrfToken: _csrf, ...publicSession} = session;
  const demo = {...publicSession, accessToken:"demo-token"};
  const now = new Date("2026-09-03T21:00:00.000Z");
  try {
    delete process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
    storeClinicianSession(storage, demo);
    assert.equal(loadClinicianSession(storage, now), null);
    process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION = "true";
    storeClinicianSession(storage, demo);
    assert.deepEqual(loadClinicianSession(storage, now), demo);
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
    else process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION = previous;
  }
});

test("manual logout removes the browser session immediately", () => {
  const storage = memoryStorage();
  storeClinicianSession(storage, session);
  clearClinicianSession(storage);
  assert.equal(loadClinicianSession(storage), null);
});

test("invalid, incomplete, and malformed stored sessions are purged", () => {
  for (const encoded of ["not-json", JSON.stringify({ ...session, accessToken: "", user: null })]) {
    const storage = memoryStorage();
    storage.setItem(CLINICIAN_SESSION_STORAGE_KEY, encoded);
    assert.equal(loadClinicianSession(storage), null);
    assert.equal(storage.getItem(CLINICIAN_SESSION_STORAGE_KEY), null);
  }
});

test("server session adapters send credentials and map authentication failures", async () => {
  const originalFetch = globalThis.fetch;
  const originalLocalDemo = process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
  delete process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  try {
    globalThis.fetch = async (input, init) => {
      requests.push({ url: String(input), init });
      return Response.json(session);
    };
    assert.deepEqual(await createClinicianSession({ username: "clinician", password: "password" }), session);
    assert.deepEqual(await rotateClinicianCredential("old password", "new password value", "csrf-proof"), session);
    await endClinicianSession("csrf-proof");
    assert.deepEqual(requests.map(({ url, init }) => [url, init?.method]), [
      [expectedApiUrl("/api/sessions"), "POST"],
      [expectedApiUrl("/api/sessions/password"), "POST"],
      [expectedApiUrl("/api/sessions/current"), "DELETE"],
    ]);
    assert.equal((requests[1]!.init?.headers as Record<string, string>)["x-csrf-token"], "csrf-proof");

    globalThis.fetch = async () => new Response(null, { status: 401 });
    await assert.rejects(createClinicianSession({ username: "bad", password: "bad" }), /legacy.http401/i);
    await assert.rejects(rotateClinicianCredential("bad", "new password value", "csrf"), /legacy.http401/i);
    globalThis.fetch = async () => new Response(null, { status: 503 });
    await assert.rejects(createClinicianSession({ username: "user", password: "password" }), /legacy.http503/i);
    await assert.rejects(rotateClinicianCredential("old", "new password value", "csrf"), /legacy.http503/i);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalLocalDemo === undefined) delete process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION;
    else process.env.NEXT_PUBLIC_USE_LOCAL_DEMO_SESSION = originalLocalDemo;
  }
});


test("installation sessions persist without an agency but unscoped ordinary sessions are rejected", () => {
  const storage = memoryStorage();
  const installation = { ...session, organization: null, installationOwner: true };
  storeClinicianSession(storage, installation);
  assert.deepEqual(loadClinicianSession(storage, new Date("2026-09-03T21:00:00.000Z")), installation);
  storage.setItem(CLINICIAN_SESSION_STORAGE_KEY, JSON.stringify({ ...installation, installationOwner: false }));
  assert.equal(loadClinicianSession(storage, new Date("2026-09-03T21:00:00.000Z")), null);
});

test("a completion URL cannot bypass tab, installation, or server identity checks", async () => {
  const { resumeClinicianSession } = await import("../app/clinician-session");
  const { INSTALLATION_GENERATION_KEY } = await import("../app/installation-transition-generation");
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, "window"), priorFetch = globalThis.fetch;
  const localStorage = memoryStorage(), sessionStorage = memoryStorage(), key = "open-triage.personal-return.v1";
  Object.defineProperty(globalThis, "window", {configurable:true, value:{
    localStorage, sessionStorage, location:{hostname:"localhost",search:"?authentication=completed"}
  }});
  try {
    localStorage.setItem(INSTALLATION_GENERATION_KEY, "new");
    let requests = 0;
    const fresh = {...session, authenticationSource:"oidc", csrfToken:"fresh", expiresAt:"2099-01-01T00:00:00Z"};
    globalThis.fetch = async () => { requests++; return Response.json(fresh); };
    assert.equal(await resumeClinicianSession(null), null);
    sessionStorage.setItem(key, JSON.stringify("old"));
    assert.equal(await resumeClinicianSession(null), null);
    assert.equal(requests, 0);
    sessionStorage.setItem(key, JSON.stringify("new"));
    assert.deepEqual(await resumeClinicianSession(null), fresh);
    assert.equal(loadClinicianSession(localStorage)?.csrfToken, "fresh");
    assert.equal(loadClinicianSession(localStorage)?.accessToken, undefined);
    assert.equal(requests, 1);
    assert.equal(await resumeClinicianSession(null), null);
    for (const invalid of [{...fresh,authenticationSource:"local"}, {...fresh,csrfToken:null}, {...fresh,expiresAt:"2000-01-01T00:00:00Z"}]) {
      sessionStorage.setItem(key, JSON.stringify("new"));
      globalThis.fetch = async () => Response.json(invalid);
      assert.equal(await resumeClinicianSession(null), null);
    }
  } finally {
    globalThis.fetch = priorFetch;
    if (priorWindow) Object.defineProperty(globalThis, "window", priorWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
