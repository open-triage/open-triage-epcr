import assert from "node:assert/strict";
import test from "node:test";
import { Body, Controller, Module, Post } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { PlatformErrorFilter } from "../dist/platform-error.filter.js";
import { configureRequestBodies } from "../dist/request-bodies.js";
import { securityHeaders } from "../dist/security-headers.js";
import { ClinicianSessionController } from "../dist/sessions/clinician-session.controller.js";
import { ClinicianSessionService } from "../dist/sessions/clinician-session.service.js";
import { CsrfGuard } from "../dist/sessions/csrf.guard.js";

test("the HTTP boundary accepts JSON logins and reserves large bodies for clinical commands", async t => {
  const logins = [];
  const sessions = {
    async create(command) {
      logins.push(command);
      return { sessionToken: "fixture", session: { expiresAt: "2099-01-01T00:00:00Z" } };
    },
  };
  class ReportFixture {
    save(body) { return { size: body.document.length }; }
  }
  Controller("reports")(ReportFixture);
  Post()(ReportFixture.prototype, "save", Object.getOwnPropertyDescriptor(ReportFixture.prototype, "save"));
  Body()(ReportFixture.prototype, "save", 0);
  class FixtureModule {}
  Module({ controllers: [ClinicianSessionController, ReportFixture],
    providers: [{ provide: ClinicianSessionService, useValue: sessions }] })(FixtureModule);
  const app = await NestFactory.create(FixtureModule, { logger: false, bodyParser: false, abortOnError: false });
  t.after(() => app.close());
  app.use(securityHeaders);
  configureRequestBodies(app);
  app.setGlobalPrefix("api");
  app.useGlobalGuards(new CsrfGuard(sessions));
  app.useGlobalFilters(new PlatformErrorFilter());
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const post = (path, body, type = "application/json; charset=utf-8") =>
    fetch(`${base}/api/${path}`, { method: "POST", headers: { "content-type": type }, body });

  const credentials = { username: "test", password: "example password" };
  const form = await post("sessions", new URLSearchParams(credentials).toString(), "application/x-www-form-urlencoded");
  assert.equal(form.status, 400);
  assert.equal(form.headers.get("set-cookie"), null);
  const document = "a".repeat(64 * 1024);
  for (const path of ["sessions?next=/", "Sessions/", "sessions/reauthenticate", "installations/enroll"]) {
    const response = await post(path, JSON.stringify({ ...credentials, document }));
    assert.equal(response.status, 413, path);
    assert.equal(response.headers.get("cache-control"), "no-store, private");
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.deepEqual(logins, []);
  const login = await post("sessions", JSON.stringify(credentials));
  assert.equal(login.status, 201);
  assert.equal(login.headers.get("cache-control"), "no-store, private");
  assert.deepEqual(logins, [credentials]);
  const report = await post("reports", JSON.stringify({ document }));
  assert.equal(report.status, 201);
  assert.deepEqual(await report.json(), { size: document.length });
});
