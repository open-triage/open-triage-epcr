import assert from "node:assert/strict";
import test from "node:test";
import { NotFoundException } from "@nestjs/common";
import { HealthController } from "../dist/health.controller.js";
import { databaseLoggingEnabled } from "../dist/database/database.module.js";
import { ANDROID_API_CAPABILITIES } from "@open-triage/contracts/android-client-protocol";

test("development health details identify the checkout and database without exposing a URL", async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    const controller = new HealthController({ query: async () => [{
      database_name: "open_triage_feature", postgres_version: "17.4"
    }] });
    const details = await controller.getDevelopmentDetails();
    assert.equal(details.database.name, "open_triage_feature");
    assert.equal(details.runtime.workingDirectory, process.cwd());
    assert.doesNotMatch(JSON.stringify(details), /DATABASE_URL|password|postgres:\/\//i);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test("runtime details and SQL parameter logging require explicit development mode", async () => {
  const previous = process.env.NODE_ENV;
  try {
    const controller = new HealthController({ query: async () => { throw new Error("must not query"); } });
    for (const mode of ["production", "staging", "test", undefined]) {
      if (mode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = mode;
      await assert.rejects(controller.getDevelopmentDetails(), NotFoundException);
      assert.equal(databaseLoggingEnabled({ NODE_ENV: mode, DATABASE_LOGGING: "true" }), false);
    }
    assert.equal(databaseLoggingEnabled({ NODE_ENV: "development" }), false);
    assert.equal(databaseLoggingEnabled({ NODE_ENV: "development", DATABASE_LOGGING: "true" }), true);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test("public production health advertises the shared Android protocol independently of deployment provenance", () => {
  const controller = new HealthController({ query: async () => { throw new Error("must not query"); } });
  const previous = process.env.OPEN_TRIAGE_BUILD_SHA;
  try {
    for (const source of ["a".repeat(40), "b".repeat(40)]) {
      process.env.OPEN_TRIAGE_BUILD_SHA = source;
      assert.deepEqual(controller.getHealth(), { status: "ok", service: "open-triage-api", androidApiProtocol: 1, androidApiCapabilities: ANDROID_API_CAPABILITIES });
      assert(controller.getHealth().androidApiCapabilities.includes("native-enrollment-attempt-v1"));
      assert(controller.getHealth().androidApiCapabilities.includes("native-enrollment-outcome-v1"));
      assert(controller.getHealth().androidApiCapabilities.includes("native-oidc-return-v1"));
      assert(controller.getHealth().androidApiCapabilities.includes("audio-webm-live-v1"));
      assert(controller.getHealth().androidApiCapabilities.includes("android-upgrade-policy-v1"));
      assert(controller.getHealth().androidApiCapabilities.includes("native-agency-handoff-v1"));
      assert(controller.getHealth().androidApiCapabilities.includes("personal-session-continuation-v1"));
      assert(controller.getHealth().androidApiCapabilities.includes("android-upgrade-gate-v1"));
    }
  } finally {
    if (previous === undefined) delete process.env.OPEN_TRIAGE_BUILD_SHA;
    else process.env.OPEN_TRIAGE_BUILD_SHA = previous;
  }
});
