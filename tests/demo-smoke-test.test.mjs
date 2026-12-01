import assert from "node:assert/strict";
import test from "node:test";

import { verifyPublicDemo } from "../scripts/demo-smoke-test.mjs";
import productionSettings from "../packages/contracts/config/installation.production.json" with { type: "json" };

const sessionCookie = "open_triage_session=sensitive-session-token";
const sensitiveCallNumber = "PRIVATE-CALL-123";
const securityHeaders = {
  "content-security-policy": "default-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(self), microphone=(self), geolocation=()",
  "x-frame-options": "DENY",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

function htmlResponse(value, status = 200, headers = {}) {
  return new Response(value, { status, headers: { ...securityHeaders, ...headers } });
}

function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...securityHeaders, "content-type": "application/json", ...headers },
  });
}

test("verifies HTTPS routing, health, login, and an authenticated read", async () => {
  const requests = [];
  const output = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    const path = new URL(url).pathname;
    if (path === "/") return htmlResponse("<title>OpenTriage synthetic encounter</title>");
    if (path === "/api/health") return jsonResponse({ status: "ok", service: "open-triage-api" });
    if (path === "/api/installation") return jsonResponse({
      settings: { ...productionSettings, timeZone: "America/Toronto", regionalFormat: "en-US", signIn: {
        brandText: "Configured EMS", helperText: "Use your agency-issued credentials.",
      } },
    });
    if (path === "/api/sessions") return jsonResponse({ csrfToken: "csrf-proof" }, 200, {
      "set-cookie": `${sessionCookie}; Path=/api; HttpOnly; Secure; SameSite=Strict`,
    });
    if (path === "/api/calls/assigned") {
      return jsonResponse({
        assignedCalls: [{ callNumber: sensitiveCallNumber }],
        canceledAssignmentIds: [],
      });
    }
    return new Response(null, { status: 404 });
  };

  await verifyPublicDemo({
    frontendUrl: "https://demo.opentriage.org",
    apiUrl: "https://api.demo.opentriage.org",
    readinessAttempts: 1,
    readinessDelayMilliseconds: 0,
  }, { fetchImpl, log: (message) => output.push(message) });

  assert.deepEqual(requests.map(({ url }) => url), [
    "https://demo.opentriage.org/",
    "https://api.demo.opentriage.org/api/health",
    "https://demo.opentriage.org/api/installation",
    "https://demo.opentriage.org/api/sessions",
    "https://demo.opentriage.org/api/calls/assigned",
  ]);
  assert.equal(requests[4].init.headers.cookie, sessionCookie);
  assert.equal(output.length, 5);
  assert.doesNotMatch(output.join("\n"), /sensitive-session-token|PRIVATE-CALL-123/);
});

for (const [label, overrides, expected] of [
  ["invalid time zone", { timeZone: "Mars/Olympus" }, /time zone is invalid/],
  ["invalid regional format", { regionalFormat: "invented" }, /regional format is invalid/],
  ["changed authentication", { authentication: { ...productionSettings.authentication, minimumPasswordLength: 8 } }, /configuration is inconsistent/],
  ["changed retention", { clinicalRetention: { ...productionSettings.clinicalRetention, automaticDeletionEnabled: true } }, /configuration is inconsistent/],
  ["unknown setting", { fixture: true }, /configuration is inconsistent/],
]) test(`installation smoke validation rejects ${label} before login`, async () => {
  let login = false;
  await assert.rejects(verifyPublicDemo({
    frontendUrl: "https://demo.opentriage.org", apiUrl: "https://api.demo.opentriage.org", readinessAttempts: 1,
  }, { log() {}, fetchImpl: async (url) => {
    const path = new URL(url).pathname;
    if (path === "/") return htmlResponse("OpenTriage synthetic encounter");
    if (path === "/api/health") return jsonResponse({ status: "ok", service: "open-triage-api" });
    if (path === "/api/installation") return jsonResponse({ settings: { ...productionSettings, ...overrides } });
    login = true;
    throw new Error("Login must not be attempted");
  } }), expected);
  assert.equal(login, false);
});

test("installation smoke policy comparison accepts JSON property reordering", async () => {
  const settings = Object.fromEntries(Object.entries(productionSettings).reverse().map(([key, value]) => [key,
    value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse()) : value]));
  await verifyPublicDemo({ frontendUrl: "https://demo.opentriage.org", apiUrl: "https://api.demo.opentriage.org", readinessAttempts: 1 }, {
    log() {}, fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      if (path === "/") return htmlResponse("OpenTriage synthetic encounter");
      if (path === "/api/health") return jsonResponse({ status: "ok", service: "open-triage-api" });
      if (path === "/api/installation") return jsonResponse({ settings });
      if (path === "/api/sessions") return jsonResponse({ csrfToken: "csrf" }, 200, {
        "set-cookie": `${sessionCookie}; Path=/api; HttpOnly; Secure; SameSite=Strict`,
      });
      return jsonResponse({ assignedCalls: [], canceledAssignmentIds: [] });
    },
  });
});

test("requires HTTPS before sending credentials", async () => {
  let calls = 0;
  await assert.rejects(
    verifyPublicDemo({
      frontendUrl: "http://demo.opentriage.org",
      apiUrl: "https://api.demo.opentriage.org",
      readinessAttempts: 1,
    }, { fetchImpl: async () => { calls += 1; } }),
    /must use HTTPS/,
  );
  assert.equal(calls, 0);
});

test("fails before login when either public surface loses a required security header", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const path = new URL(url).pathname;
    if (path === "/") return htmlResponse("<title>OpenTriage synthetic encounter</title>");
    return jsonResponse({ status: "ok", service: "open-triage-api" }, 200, {
      "strict-transport-security": "",
    });
  };

  await assert.rejects(
    verifyPublicDemo({
      frontendUrl: "https://demo.opentriage.org",
      apiUrl: "https://api.demo.opentriage.org",
      readinessAttempts: 1,
      readinessDelayMilliseconds: 0,
    }, { fetchImpl, log() {} }),
    /API health returned an invalid Strict-Transport-Security policy/,
  );
  assert.equal(calls, 2);
});

test("rejects a permissive CSP even when it prevents framing", async () => {
  let calls = 0;
  await assert.rejects(
    verifyPublicDemo({
      frontendUrl: "https://demo.opentriage.org",
      apiUrl: "https://api.demo.opentriage.org",
      readinessAttempts: 1,
      readinessDelayMilliseconds: 0,
    }, {
      fetchImpl: async () => {
        calls += 1;
        return htmlResponse("<title>OpenTriage synthetic encounter</title>", 200, {
          "content-security-policy": "default-src *; frame-ancestors 'none'",
        });
      },
      log() {},
    }),
    /invalid Content-Security-Policy/,
  );
  assert.equal(calls, 1);
});

test("fails before login when the frontend CSP blocks protected media previews", async () => {
  let calls = 0;
  await assert.rejects(
    verifyPublicDemo({
      frontendUrl: "https://demo.opentriage.org",
      apiUrl: "https://api.demo.opentriage.org",
      readinessAttempts: 1,
      readinessDelayMilliseconds: 0,
    }, {
      fetchImpl: async () => {
        calls += 1;
        return htmlResponse("<title>OpenTriage synthetic encounter</title>", 200, {
          "content-security-policy": "default-src 'none'; img-src 'self' data:; frame-ancestors 'none'",
        });
      },
      log() {},
    }),
    /does not allow protected media previews/,
  );
  assert.equal(calls, 1);
});

test("rejects permissions that block media capture or expose capabilities to other origins", async () => {
  for (const policy of [
    "camera=(), microphone=(), geolocation=()",
    "camera=*, microphone=(self), geolocation=()",
    "camera=(self), microphone=*, geolocation=()",
    "camera=(self), microphone=(self), geolocation=(self)",
    'camera=(self "https://example.com"), microphone=(self), geolocation=()',
  ]) {
    await assert.rejects(
      verifyPublicDemo({
        frontendUrl: "https://demo.opentriage.org",
        apiUrl: "https://api.demo.opentriage.org",
        readinessAttempts: 1,
      }, {
        fetchImpl: async () => htmlResponse("<title>OpenTriage synthetic encounter</title>", 200, {
          "permissions-policy": policy,
        }),
        log() {},
      }),
      /invalid Permissions-Policy/,
    );
  }
});

test("supports an upgraded demo whose administered legacy fixture identity is preserved", async () => {
  const attemptedCredentials = [];
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === "/") return htmlResponse("<title>OpenTriage synthetic encounter</title>");
    if (path === "/api/health") return jsonResponse({ status: "ok", service: "open-triage-api" });
    if (path === "/api/installation") return jsonResponse({ settings: productionSettings });
    if (path === "/api/sessions") {
      const candidate = JSON.parse(init.body);
      attemptedCredentials.push(candidate);
      if (candidate.username === "demo") return jsonResponse({}, 401);
      return jsonResponse({ csrfToken: "csrf-proof" }, 200, {
        "set-cookie": `${sessionCookie}; Path=/api; HttpOnly; Secure; SameSite=Strict`,
      });
    }
    if (path === "/api/calls/assigned") {
      return jsonResponse({ assignedCalls: [], canceledAssignmentIds: [] });
    }
    return new Response(null, { status: 404 });
  };

  await verifyPublicDemo({
    frontendUrl: "https://demo.opentriage.org",
    apiUrl: "https://api.demo.opentriage.org",
    readinessAttempts: 1,
    readinessDelayMilliseconds: 0,
  }, { fetchImpl, log() {} });

  assert.deepEqual(attemptedCredentials.map(({ username }) => username), ["demo", "demo.admin"]);
});

test("fails on an unsuccessful authenticated read without logging its body", async () => {
  const output = [];
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/") return htmlResponse("<title>OpenTriage synthetic encounter</title>");
    if (path === "/api/health") return jsonResponse({ status: "ok", service: "open-triage-api" });
    if (path === "/api/installation") return jsonResponse({ settings: productionSettings });
    if (path === "/api/sessions") return jsonResponse({ csrfToken: "csrf-proof" }, 200, {
      "set-cookie": `${sessionCookie}; Path=/api; HttpOnly; Secure; SameSite=Strict`,
    });
    return new Response(`sensitive response ${sensitiveCallNumber}`, { status: 503 });
  };

  await assert.rejects(
    verifyPublicDemo({
      frontendUrl: "https://demo.opentriage.org",
      apiUrl: "https://api.demo.opentriage.org",
      readinessAttempts: 1,
      readinessDelayMilliseconds: 0,
    }, { fetchImpl, log: (message) => output.push(message) }),
    /Authenticated read returned HTTP 503/,
  );
  assert.doesNotMatch(output.join("\n"), /sensitive-session-token|PRIVATE-CALL-123/);
});

for (const [frontendUrl, apiUrl] of [
  ["https://portal.example.test", "https://api.example.test"],
  ["https://agency-a.example.test", "https://api.example.test"],
  ["https://agency-b.example.test", "https://agency-b.example.test"],
]) {
  test(`smoke authentication stays on the browser origin ${frontendUrl}`, async () => {
    const applicationRequests = [];
    await verifyPublicDemo({ frontendUrl, apiUrl, readinessAttempts: 1 }, {
      log() {},
      fetchImpl: async (input, init = {}) => {
        const url = new URL(input);
        if (url.pathname === "/") return htmlResponse("OpenTriage synthetic encounter");
        if (url.pathname === "/api/health") {
          assert.equal(url.origin, apiUrl);
          return jsonResponse({ status: "ok", service: "open-triage-api" });
        }
        // A real agency-aware API rejects unknown hosts and a browser cannot
        // share host-only session cookies across these two origins.
        assert.equal(url.origin, frontendUrl);
        applicationRequests.push(url.pathname);
        if (url.pathname === "/api/installation") return jsonResponse({ settings: productionSettings });
        if (url.pathname === "/api/sessions") return jsonResponse({ csrfToken: "csrf" }, 200, {
          "set-cookie": `${sessionCookie}; Path=/api; HttpOnly; Secure; SameSite=Strict`,
        });
        assert.equal(init.headers.cookie, sessionCookie);
        return jsonResponse({ assignedCalls: [], canceledAssignmentIds: [] });
      },
    });
    assert.deepEqual(applicationRequests, ["/api/installation", "/api/sessions", "/api/calls/assigned"]);
  });
}
