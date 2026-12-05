import { expect, test, type Page, type Route } from "@playwright/test";
import type { AssignedCall, EncounterDocument, OpenAssignmentResponse } from "@open-triage/contracts";
import demoAssignedCalls from "../public/demo-assigned-calls.json";
import demoOpenAssignment from "../public/demo-open-assignment.json";
import { incidentSummary } from "../app/incident-document";
import productionSettings from "@open-triage/contracts/config/installation.production.json";

const assignedCall = demoAssignedCalls.assignedCalls[0] as AssignedCall;
const generatedSummary = incidentSummary(demoOpenAssignment.report.document as EncounterDocument);

const replacementCall = {
  ...assignedCall,
  id: "42000000-0000-4000-8000-000000000012",
  callNumber: "SYN-20260903-002",
  dispatchedAt: "2026-09-03T12:15:00.000Z"
} as const;

const openedAssignment = {
  ...demoOpenAssignment,
  replacementAssignment: replacementCall
} as OpenAssignmentResponse;

const openCalls = [{
  reportId: openedAssignment.report.id,
  callNumber: assignedCall.callNumber,
  lastSavedAt: "2026-09-03T14:05:00.000Z",
  syncStatus: "saved",
  validationErrorCount: 2,
  revision: 3,
  formVersionId: openedAssignment.report.formVersionId,
  catalogReleaseId: openedAssignment.report.catalogReleaseId
}, {
  reportId: "42000000-0000-4000-8000-000000000099",
  callNumber: "SYN-20260903-000",
  lastSavedAt: "2026-09-03T13:05:00.000Z",
  syncStatus: "saved",
  validationErrorCount: 0,
  revision: 1,
  formVersionId: "32000000-0000-4000-8000-000000000099",
  catalogReleaseId: openedAssignment.report.catalogReleaseId
}] as const;

async function signIn(page: Page) {
  await page.goto("/");
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await page.getByLabel("Username").fill("demo");
  await page.getByLabel("Password").fill("opentriagedemo");
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function expectUnobscuredEncounterHeader(page: Page) {
  await expect.poll(async () => {
    const [header, toolbar] = await Promise.all([
      page.locator(".encounter-header").boundingBox(), page.locator(".session-bar").boundingBox(),
    ]);
    return header && toolbar ? header.y - (toolbar.y + toolbar.height) : -1;
  }).toBeGreaterThanOrEqual(0);
}

function fulfill(route: Route, assignedCalls: ReadonlyArray<AssignedCall> = [assignedCall], canceledAssignmentIds: string[] = []) {
  return route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ assignedCalls, canceledAssignmentIds, refreshedAt: new Date().toISOString() })
  });
}

test("open report terminology is used for visible copy and UI identifiers", async ({ page }) => {
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route, []));
  await page.route("**/demo-open-calls.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ openCalls: [], completedReportIds: [], refreshedAt: new Date().toISOString() }),
  }));
  await signIn(page);

  const section = page.getByRole("region", { name: "Open reports" });
  await expect(section).toBeVisible();
  await expect(section).toHaveClass(/open-reports/);
  await expect(section.getByRole("heading", { name: "Open reports" })).toHaveAttribute("id", "open-reports-title");
  await expect(section.getByRole("button", { name: "New patient" })).toBeEnabled();
  await expect(section.getByText("You have no open reports.")).toBeVisible();
  await expect(page.locator("#open-calls-title, .open-calls, .open-call-card")).toHaveCount(0);
});

test("the demo unit's assigned call shows its operational summary and cancellation refresh when returning to the app", async ({ page }) => {
  let canceled = false;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route, canceled ? [] : [assignedCall], canceled ? [assignedCall.id] : []));
  await signIn(page);

  await expect(page.getByRole("heading", { name: "Timeline" })).toHaveCount(0);
  await expect(page.locator(".encounter-header")).toHaveCount(0);

  const section = page.getByRole("region", { name: "Assigned calls" });
  await expect(page.getByRole("region", { name: "Open reports" })).toBeVisible();
  const languageSelector = page.getByRole("button", { name: "Choose language" });
  await expect(languageSelector).toBeVisible();
  await expect(page.locator(".session-bar > .session-language-selector")).toHaveCount(1);
  const identityBox = await page.getByText("Signed in as Synthetic Clinician").boundingBox();
  expect(Math.abs((identityBox!.x + identityBox!.width / 2) - page.viewportSize()!.width / 2)).toBeLessThanOrEqual(1);
  expect(await page.locator(".authenticated-shell > div > section h1").allTextContents()).toEqual(["Assigned calls", "Open reports"]);
  const card = section.locator(".assigned-call-card");
  await expect(card).toContainText(assignedCall.callNumber);
  await expect(card).toContainText(assignedCall.unit.callSign);
  await expect(card).toContainText(assignedCall.dispatchReason!);
  await expect(card).toContainText(assignedCall.dispatchPriority!.display);
  await expect(card).toContainText("Assigned", { ignoreCase: true });
  const dispatchedAt = await page.evaluate((value) => new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value)), assignedCall.dispatchedAt);
  await expect(card.getByText(dispatchedAt)).toBeVisible();

  canceled = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(card).toHaveCount(0);
  await expect(section.getByRole("status")).toHaveCount(0);
});

test("an absent dispatch reason has a neutral label and never falls back to chief complaint", async ({ page }) => {
  const privacyLimitedCall = { ...assignedCall, dispatchReason: null, chiefComplaint: "PRIVATE CHIEF COMPLAINT" };
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route, [privacyLimitedCall]));
  await signIn(page);
  const card = page.getByRole("region", { name: "Assigned calls" }).locator(".assigned-call-card");
  await expect(card).toContainText("Dispatch reason not provided");
  await expect(card).not.toContainText("PRIVATE CHIEF COMPLAINT");
});

test("assignment polling runs every ten seconds only while visible and refreshes on foreground return", async ({ page }) => {
  let requests = 0;
  await page.clock.install();
  await page.route("**/demo-assigned-calls.json", async (route) => {
    requests += 1;
    await fulfill(route);
  });
  await signIn(page);
  await expect(page.getByText(assignedCall.callNumber, { exact: true })).toBeVisible();
  const launchRequests = requests;

  await page.clock.fastForward(10_000);
  await expect.poll(() => requests).toBeGreaterThan(launchRequests);
  await expect(page.getByRole("button", { name: "Choose language" })).toBeVisible();
  const visibleRequests = requests;

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(30_000);
  expect(requests).toBe(visibleRequests);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => requests).toBeGreaterThan(visibleRequests);
});

test("opening an assignment enters documentation and a retry resolves to the same report", async ({ page }) => {
  let opens = 0;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route("**/demo-open-assignment.json", async (route) => {
    opens += 1;
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(openedAssignment) });
  });
  await page.route(`**/api/calls/${assignedCall.id}/open`, async (route) => {
    opens += 1;
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(openedAssignment) });
  });
  await signIn(page);

  await page.getByRole("button", { name: "Open call", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Assigned calls" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Open reports" })).toHaveCount(0);
  await expect(page.getByText(replacementCall.callNumber, { exact: true })).toBeHidden();
  await expect(page.getByText(`Documenting call ${assignedCall.callNumber} in its pinned form`, { exact: true })).toBeVisible();
  await expect(page.locator(".encounter-header")).toContainText(`Incident ${generatedSummary.incidentNumber}`);
  await expect(page.locator(".encounter-header")).toContainText(`Response ${generatedSummary.responseNumber}`);
  await expect(page.locator(".encounter-header")).toContainText(`Unit ${generatedSummary.callSign}`);
  await expect(page.locator(".encounter-header")).toContainText(generatedSummary.location);
  await expectUnobscuredEncounterHeader(page);
  await expect(page.locator(".encounter-header")).not.toContainText(assignedCall.dispatchReason!);
  await expect(page.locator(".encounter-header")).not.toContainText(`${generatedSummary.incidentNumber} · ${generatedSummary.responseNumber}`);
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit patient information" })).toHaveCount(0);

  const retriedReportId = await page.evaluate(async ({ assignmentId }) => {
    const stored = JSON.parse(localStorage.getItem("open-triage.clinician-session.v1")!);
    const response = await fetch(`/api/calls/${assignmentId}/open`, {
      method: "POST",
      headers: { authorization: `Bearer ${stored.accessToken}` }
    });
    return (await response.json()).report.id;
  }, { assignmentId: assignedCall.id });
  expect(retriedReportId).toBe(openedAssignment.report.id);
  expect(opens).toBe(2);
});

test("encounter edits debounce through the revisioned draft API and Save & close awaits persistence", async ({ page }) => {
  const savedCommands: Array<Record<string, unknown>> = [];
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify(openedAssignment)
  }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/draft-changes`, async (route) => {
    const command = route.request().postDataJSON() as Record<string, unknown>;
    savedCommands.push(command);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({
      id: openedAssignment.report.id, status: "draft", revision: Number(command.expectedRevision) + 1
    }) });
  });
  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();

  await page.getByRole("button", { name: "Add clinical note" }).click();
  await page.getByLabel("Note summary").fill("Persist this without completing validation");
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Saving");

  await page.getByRole("button", { name: "Save & close" }).click();
  await expect(page.locator(".active-report-notice")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Assigned calls" })).toBeVisible();
  expect(savedCommands).toHaveLength(1);
  expect(savedCommands[0]?.expectedRevision).toBe(0);
  expect(savedCommands[0]?.commandId).toMatch(/^[0-9a-f-]{36}$/);
  expect(JSON.stringify(savedCommands[0])).toContain("Persist this without completing validation");
});

test("Save & close carries the form's current validation error count onto the open call", async ({ page }) => {
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify(openedAssignment)
  }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/draft-changes`, async (route) => {
    const command = route.request().postDataJSON() as { expectedRevision: number };
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({
      id: openedAssignment.report.id, status: "draft", revision: command.expectedRevision + 1
    }) });
  });
  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();

  await page.getByRole("button", { name: "Add clinical note" }).click();
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await expect(page.getByRole("button", { name: /Checklist, 1 error, 1 warning/ })).toBeVisible();
  await page.getByRole("button", { name: "Save & close" }).click();

  const card = page.getByRole("region", { name: "Open reports" }).locator(".open-report-card").filter({ hasText: assignedCall.callNumber });
  await expect(card).toContainText("Validation errors1");
});

test("Sign record requires acknowledged validation and removes the report from Open reports", async ({ page }) => {
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify(openedAssignment)
  }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/draft-changes`, async (route) => {
    const command = route.request().postDataJSON() as { expectedRevision: number };
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({
      id: openedAssignment.report.id, status: "draft", revision: command.expectedRevision + 1
    }) });
  });
  await page.route(`**/api/reports/${openedAssignment.report.id}/sign`, async (route) => {
    const command = route.request().postDataJSON() as { expectedRevision: number };
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({
      id: openedAssignment.report.id, status: "signed", revision: command.expectedRevision + 1
    }) });
  });
  await signIn(page);
  await page.getByRole("button", { name: "Stationary" }).click();
  await page.getByRole("button", { name: "Open call" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 3_000 });
  await page.getByRole("button", { name: "Populate" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 3_000 });

  await page.getByRole("button", { name: "Review & sign" }).click();
  await expect(page.getByRole("button", { name: "Sign record" })).toBeDisabled();
  await expect(page.getByText("At least one set of vital signs should be documented.")).toHaveCount(0);
  const acknowledgements = await page.getByLabel("I reviewed and acknowledge this warning").all();
  expect(acknowledgements.length).toBeGreaterThan(0);
  for (const acknowledgement of acknowledgements) await acknowledgement.check();
  await page.getByRole("button", { name: "Sign record" }).click();

  await expect(page.getByRole("heading", { name: "Assigned calls" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Open reports" }).getByText(assignedCall.callNumber, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue editing" })).toHaveCount(0);
});

test("draft synchronization immediately rebases a rejected retry without showing a persistent conflict", async ({ page }) => {
  const commandIds: string[] = [];
  const expectedRevisions: number[] = [];
  const systolicValues: unknown[] = [];
  let requests = 0;
  let activeRequests = 0;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(openedAssignment) }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/draft-changes`, async (route) => {
    requests += 1;
    const command = route.request().postDataJSON() as {
      commandId: string;
      expectedRevision: number;
      occurrences?: ReadonlyArray<{ elementId: string; value: { value?: unknown } }>;
    };
    commandIds.push(command.commandId);
    expectedRevisions.push(command.expectedRevision);
    systolicValues.push(...(command.occurrences ?? [])
      .filter(({ elementId }) => elementId === "eVitals.06")
      .map(({ value }) => value.value));
    if (requests === 1) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ id: openedAssignment.report.id, status: "draft", revision: 1 }) });
    if (requests === 2) return route.abort("internetdisconnected");
    if (requests === 3) return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ message: "Draft revision is stale" }) });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({
      id: openedAssignment.report.id, status: "draft", revision: command.expectedRevision + 1,
    }) });
  });
  await page.route(`**/api/reports/${openedAssignment.report.id}/active`, (route) => {
    activeRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        reportId: openedAssignment.report.id,
        reportRevision: 6,
        dispatchRevision: 1,
        document: openedAssignment.report.document,
        dispatchConflicts: [],
        dispatchCancellation: null,
      }),
    });
  });
  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Saving");
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 3_000 });

  await page.getByRole("button", { name: "Add vital signs" }).click();
  await page.getByRole("dialog", { name: "Vital signs" }).getByRole("textbox", { name: /Systolic BP/ }).fill("118");
  await page.getByRole("button", { name: "Add vital set" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Pending sync", { timeout: 3_000 });
  await expect.poll(async () => ({ requests, cache: await page.evaluate(() => {
    const cached = JSON.parse(localStorage.getItem("open-triage:offline-reports-v1")!)[0];
    return { revision: cached.report.revision, syncStatus: cached.syncStatus,
      queued: cached.queuedChanges.map(({ attempted, command }: { attempted: boolean; command: { commandId: string; expectedRevision: number } }) =>
        ({ attempted, commandId: command.commandId, expectedRevision: command.expectedRevision })) };
  }) })).toEqual({ requests: 4, cache: { revision: 7, syncStatus: "saved", queued: [] } });
  expect(activeRequests).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 5_000 });
  await expect(page.getByRole("button", { name: /Vital signs.*BP 118/ })).toBeVisible();
  expect(commandIds[1]).toBe(commandIds[2]);
  expect(commandIds[3]).not.toBe(commandIds[2]);
  expect(expectedRevisions[3]).toBe(6);
  expect(systolicValues).toContain(118);
  expect(systolicValues).not.toContain("118");

  await page.getByRole("button", { name: "Save & close" }).click();
  await expect(page.locator(".active-report-notice")).toHaveCount(0);
});

test("a no-op conflict recovery does not block a later edit from rebasing", async ({ page }) => {
  const expectedRevisions: number[] = [];
  let requests = 0;
  let activeRequests = 0;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify(openedAssignment)
  }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/draft-changes`, async (route) => {
    requests += 1;
    const command = route.request().postDataJSON() as { expectedRevision: number };
    expectedRevisions.push(command.expectedRevision);
    if (requests <= 2) return route.fulfill({
      status: 409, contentType: "application/json", body: JSON.stringify({ message: "Draft revision is stale" })
    });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({
      id: openedAssignment.report.id, status: "draft", revision: command.expectedRevision + 1
    }) });
  });
  await page.route(`**/api/reports/${openedAssignment.report.id}/active`, (route) => {
    activeRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        reportId: openedAssignment.report.id,
        reportRevision: 6,
        dispatchRevision: 1,
        document: openedAssignment.report.document,
        dispatchConflicts: [],
        dispatchCancellation: null,
      }),
    });
  });

  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();
  await expect.poll(() => requests).toBe(1);
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 3_000 });
  const activeRequestsAfterNoOp = activeRequests;

  await page.getByRole("button", { name: "Add vital signs" }).click();
  await page.getByRole("dialog", { name: "Vital signs" }).getByRole("textbox", { name: /Systolic BP/ }).fill("118");
  await page.getByRole("button", { name: "Add vital set" }).click();

  await expect.poll(() => requests).toBe(3);
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 5_000 });
  expect(activeRequests).toBeGreaterThan(activeRequestsAfterNoOp);
  expect(expectedRevisions).toEqual([6, 6, 6]);
  await expect(page.getByRole("button", { name: /Vital signs.*BP 118/ })).toBeVisible();
});

async function installDemoDraft(page: Page) {
  const testReportId = openedAssignment.report.id;
  await page.route(`**/api/reports/${testReportId}/signing-status`, route => route.fulfill({ json: { status: "draft" } }));
  for (const kind of ["eps", "cos"]) {
    await page.route(`**/api/reports/${testReportId}/${kind}/context`, route => route.fulfill({ json: null }));
  }
  await page.route(`**/api/reports/${testReportId}/protected-key-envelope`, (route) => route.fulfill({ status: 201, json: {
    schemaVersion: 1, recoveryHandle: route.request().postDataJSON().recoveryHandle,
    recoveryDeadline: "2099-09-29T12:00:00Z", wrappingKeyVersion: 1,
  } }));
  await page.route(`**/api/reports/${testReportId}/protected-ciphertext-receipt`, (route) => route.fulfill({ json: {
    schemaVersion: 1, recoveryDeadline: "2099-09-29T12:00:00Z",
  } }));
  await page.route(`**/api/reports/${testReportId}/protected-ciphertext-checkpoint`, (route) => route.fulfill({ json: route.request().postDataJSON() }));
  await page.route("**/api/installation", (route) => route.fulfill({ json: { settings: productionSettings } }));
  await page.route("**/api/sessions", (route) => route.fulfill({ json: {
    csrfToken: "browser-test-csrf",
    user: { id: "32000000-0000-4000-8000-000000000002", displayName: "Synthetic Clinician" },
    organization: { id: "32000000-0000-4000-8000-000000000001", name: "OpenTriage Synthetic EMS" },
    startedAt: "2026-09-13T10:00:00.000Z",
    expiresAt: "2099-09-13T18:00:00.000Z",
    capabilities: ["clinical:demo", "clinical:document"],
    workspaceAvailable: true,
  } }));
  await page.route("**/api/calls/assigned", (route) => fulfill(route));
  await page.route("**/api/reports/open", (route) => route.fulfill({ json: {
    openCalls: [], completedReportIds: [], refreshedAt: new Date().toISOString(),
  } }));
  await page.route("**/api/calls/synthetic-generation", (route) => route.fulfill({ json: {
    eligibleUnits: [assignedCall.unit], hasUnopenedCall: true,
  } }));
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify({
      ...openedAssignment,
      report: { ...openedAssignment.report, demoMutable: true },
    }),
  }));
}

test("the demo validates a saved FHIR revision and offers the WEST payload", async ({ page }) => {
  test.skip(process.env.OPEN_TRIAGE_E2E_SERVER_MODE !== "true", "Requires the server-backed mock API configuration.");
  await installDemoDraft(page);
  await page.route(`**/api/reports/${openedAssignment.report.id}/active`, route => route.fulfill({ json: {
    reportId: openedAssignment.report.id, reportRevision: 7, dispatchRevision: 0,
    document: openedAssignment.report.document, dispatchConflicts: [], dispatchCancellation: null,
  } }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/demo/fhir-validation?background=true`, route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["x-csrf-token"]).toBe("browser-test-csrf");
    return route.fulfill({ json: { jobId: "job-7" } });
  });
  let polls = 0;
  await page.route(`**/api/reports/${openedAssignment.report.id}/demo/fhir-validation/job-7`, route => {
    if (++polls === 1) return route.fulfill({ json: { phase: "loading", seconds: 12 } });
    return route.fulfill({ json: { phase: "complete", result: { revision: 7, assessments: 2, bundle: { resourceType: "Bundle" },
      outcome: { resourceType: "OperationOutcome", issue: [{ severity: "error", code: "required", diagnostics: "Missing chief complaint" }] } } } });
  });
  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();
  await page.getByRole("button", { name: "Validate FHIR" }).click();
  const dialog = page.getByRole("dialog", { name: "Validate FHIR" });
  await expect(dialog.getByRole("status")).toContainText("Loading FHIR R4 and WEST-A profiles");
  await expect(dialog.getByRole("status")).toContainText("Revision 7 · WEST assessments: 2 · Errors: 1");
  await expect(dialog).toContainText("Missing chief complaint");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download Bundle" }).click();
  expect((await download).suggestedFilename()).toBe(openedAssignment.report.id + "-bundle.json");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});

for (const recoverFirstSave of [false, true]) test(`Populate before autosave preserves manual vital signs${recoverFirstSave ? " after conflict recovery" : " in separate ordered commands"}`, async ({ page }) => {
  test.skip(process.env.OPEN_TRIAGE_E2E_SERVER_MODE !== "true", "Requires the server-backed mock API configuration.");
  let revision = 0;
  const commands: Array<{
    demoAction?: "populate" | "clear";
    groups?: ReadonlyArray<{ correlationId?: string }>;
    occurrences?: ReadonlyArray<{
      elementId: string;
      provenanceKind?: string;
      provenanceDetail?: { generator?: string };
      sourceAttributes?: Record<string, unknown>;
      value?: { value?: unknown };
    }>;
  }> = [];
  await installDemoDraft(page);
  await page.route(`**/api/reports/${openedAssignment.report.id}/active`, (route) => route.fulfill({ json: {
    reportId: openedAssignment.report.id, reportRevision: revision, dispatchRevision: 0,
    document: openedAssignment.report.document, dispatchConflicts: [], dispatchCancellation: null,
  } }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/draft-changes`, async (route) => {
    const command = route.request().postDataJSON() as typeof commands[number] & { expectedRevision: number };
    commands.push(command);
    if (recoverFirstSave && commands.length === 1) return route.fulfill({ status: 409, json: { message: "Retry this stale draft" } });
    if (command.expectedRevision !== revision) {
      return route.fulfill({ status: 409, json: { message: "Draft revision is stale" } });
    }
    if (command.demoAction === "populate") {
      const invalidGroup = command.groups?.some(({ correlationId }) => !correlationId?.startsWith("demo:stationary-populate-v1:"));
      const invalidOccurrence = command.occurrences?.some((occurrence) => occurrence.provenanceKind !== "demo" ||
        occurrence.provenanceDetail?.generator !== "stationary-populate-v1" ||
        occurrence.sourceAttributes?.["x-open-triage-demo"] !== "stationary-populate-v1");
      if (invalidGroup || invalidOccurrence) {
        return route.fulfill({ status: 409, json: { message: "Populate accepts only immutable demo-owned values" } });
      }
    }
    revision += 1;
    return route.fulfill({ status: 201, json: { id: openedAssignment.report.id, status: "draft", revision } });
  });

  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 5_000 });
  await page.clock.pauseAt(new Date());
  await page.getByRole("button", { name: "Add vital signs" }).click();
  const dialog = page.getByRole("dialog", { name: "Vital signs" });
  await dialog.getByRole("textbox", { name: /Systolic BP/ }).fill("100");
  await dialog.getByRole("textbox", { name: /Diastolic BP/ }).fill("50");
  await page.getByRole("button", { name: "Add vital set" }).click();
  await page.getByRole("button", { name: "Populate" }).click();
  await page.clock.runFor(1_000);
  await expect.poll(() => commands.some(({ demoAction }) => demoAction === "populate")).toBe(true);
  expect(commands.map(({ demoAction }) => demoAction)).toEqual(recoverFirstSave
    ? [undefined, undefined, "populate"] : [undefined, "populate"]);
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 5_000 });
  const populate = commands.find(({ demoAction }) => demoAction === "populate")!;
  expect(populate.groups?.every(({ correlationId }) => correlationId?.startsWith("demo:stationary-populate-v1:"))).toBe(true);
  expect(populate.occurrences?.every(({ provenanceKind }) => provenanceKind === "demo")).toBe(true);
  expect(commands.some((command) => command.occurrences?.some(({ elementId, value }) =>
    elementId === "eVitals.06" && value?.value === 100))).toBe(true);
});

test("an ended API session preserves queued work and resumes it after sign-in", async ({ page }) => {
  let requests = 0;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route("**/demo-open-calls.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ openCalls: [], completedReportIds: [], refreshedAt: new Date().toISOString() }),
  }));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(openedAssignment) }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/reopen`, (route) => route.abort("internetdisconnected"));
  await page.route(`**/api/reports/${openedAssignment.report.id}/draft-changes`, (route) => {
    requests += 1;
    const command = route.request().postDataJSON() as { expectedRevision: number };
    if (requests === 2) return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ message: "Session ended" }) });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({
      id: openedAssignment.report.id, status: "draft", revision: command.expectedRevision + 1,
    }) });
  });

  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();
  await expect.poll(() => requests).toBe(1);
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 3_000 });
  await page.getByRole("button", { name: "Add clinical note" }).click();
  await page.getByLabel("Note summary").fill("Preserved across API restart");
  await page.getByRole("button", { name: "Add to timeline" }).click();

  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByText("Your shift session ended. Sign in again to sync your saved work.")).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("open-triage:offline-reports-v1")!)[0].queuedChanges)).toHaveLength(1);

  await page.getByLabel("Username").fill("demo");
  await page.getByLabel("Password").fill("opentriagedemo");
  await page.getByRole("button", { name: "Sign in" }).click();
  const pendingCard = page.getByRole("region", { name: "Open reports" }).locator(".open-report-card").filter({ hasText: assignedCall.callNumber });
  await expect(pendingCard).toContainText("Saved", { timeout: 3_000 });
  await page.getByRole("region", { name: "Open reports" }).getByRole("button", { name: "Reopen report" }).click();
  await expect(page.getByText("Preserved across API restart", { exact: true })).toBeVisible();
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 3_000 });
});

test("opening the call list preserves queued edits when background recovery cannot send them", async ({ page }) => {
  const reportId = openedAssignment.report.id;
  const commandId = "52000000-0000-4000-8000-000000000013";
  let syncAttempts = 0;
  const serverCall = {
    reportId,
    callNumber: assignedCall.callNumber,
    lastSavedAt: openCalls[0].lastSavedAt,
    syncStatus: "saved",
    validationErrorCount: 0,
    revision: openedAssignment.report.revision,
    formVersionId: openedAssignment.report.formVersionId,
    catalogReleaseId: openedAssignment.report.catalogReleaseId,
  } as const;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route, []));
  await page.route("**/demo-open-calls.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ openCalls: [serverCall], completedReportIds: [], refreshedAt: new Date().toISOString() }),
  }));
  await page.route(`**/api/reports/${reportId}/draft-changes`, (route) => {
    syncAttempts += 1;
    return route.abort("internetdisconnected");
  });
  await signIn(page);
  await page.evaluate(({ call, report, userId, queuedCommandId }) => {
    localStorage.setItem("open-triage:offline-reports-v1", JSON.stringify([{
      report: { ...report, id: call.reportId, revision: call.revision, documentingUserId: userId },
      ownerUserId: userId,
      callNumber: call.callNumber,
      workflowState: "open",
      syncStatus: "pending",
      lastSavedAt: call.lastSavedAt,
      validationErrorCount: 0,
      queuedChanges: [{ attempted: false, command: { commandId: queuedCommandId, expectedRevision: call.revision, authorId: userId, deviceId: `web:${call.reportId}`, clientTime: new Date().toISOString(), groups: [], occurrences: [] } }],
    }]));
  }, { call: serverCall, report: openedAssignment.report, userId: openedAssignment.report.documentingUserId, queuedCommandId: commandId });
  await page.reload();

  const card = page.getByRole("region", { name: "Open reports" }).locator(".open-report-card").filter({ hasText: serverCall.callNumber });
  await expect.poll(() => syncAttempts).toBeGreaterThan(0);
  await expect(card).toContainText("Pending sync");
  expect(await page.evaluate(() => {
    const queued = JSON.parse(localStorage.getItem("open-triage:offline-reports-v1")!)[0].queuedChanges;
    return { length: queued.length, commandId: queued[0]?.command.commandId };
  })).toEqual({ length: 1, commandId });
});

test("a first open without connectivity leaves the assignment actionable and creates no browser report", async ({ page }) => {
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route("**/demo-open-assignment.json", (route) => route.abort("internetdisconnected"));
  await signIn(page);

  await page.getByRole("button", { name: "Open call" }).click();
  await expect(page.getByText(assignedCall.callNumber, { exact: true })).toBeVisible();
  await expect(page.locator(".assignment-error")).toContainText("Check your connection");
  const phantom = await page.evaluate(() => Object.keys(localStorage).some((key) => key.includes("report")));
  expect(phantom).toBe(false);
});

test("open reports show workflow state newest first and reopen the existing pinned report", async ({ page }) => {
  await page.setViewportSize({ width: 594, height: 951 });
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route, []));
  await page.route("**/demo-open-calls.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ openCalls, completedReportIds: [], refreshedAt: "2026-09-03T14:06:00.000Z" })
  }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/reopen`, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      callNumber: assignedCall.callNumber,
      report: { ...openedAssignment.report, revision: 3, groups: [], occurrences: [] }
    })
  }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/active`, (route) => route.fulfill({ status: 304 }));
  await signIn(page);

  const section = page.getByRole("region", { name: "Open reports" });
  const cards = section.locator(".open-report-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText(assignedCall.callNumber);
  await expect(cards.nth(0)).toContainText("Saved", { ignoreCase: true });
  await expect(cards.nth(0)).toContainText("Sep 3", { ignoreCase: true });
  await expect(cards.nth(0)).toContainText("Saved checks2 errors · review before signing");
  await expect(cards.nth(1)).toContainText("SYN-20260903-000");
  await expect(cards.nth(0)).toHaveAttribute("data-validation-status", "error");
  await expect(cards.nth(1)).toHaveAttribute("data-validation-status", "clear");
  const callNumberColors = await cards.locator(".assigned-call-title strong").evaluateAll((calls) => calls.map((call) => getComputedStyle(call).color));
  expect(callNumberColors[0]).not.toBe(callNumberColors[1]);

  await cards.nth(0).getByRole("button", { name: "Reopen report" }).click();
  const active = page.getByRole("status").filter({ hasText: `Documenting call ${assignedCall.callNumber} in its pinned form` });
  await expect(active).toBeVisible();
  await expect(active).toHaveClass(/transient-notice/);
  await expect(active).toHaveAttribute("data-report-id", openedAssignment.report.id);
  await expect(active).toHaveAttribute("data-form-version-id", openedAssignment.report.formVersionId);
  await expect(active).toHaveCSS("position", "fixed");
  await expect(active.getByRole("button")).toHaveCount(0);
  const [toastBox, shellBox, viewport] = await Promise.all([
    active.boundingBox(), page.locator(".authenticated-shell").boundingBox(), page.viewportSize()
  ]);
  expect(toastBox).not.toBeNull();
  expect(shellBox).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(toastBox!.x).toBeGreaterThanOrEqual(0);
  expect(toastBox!.x + toastBox!.width).toBeLessThanOrEqual(viewport!.width);
  expect(toastBox!.x).toBeGreaterThanOrEqual(shellBox!.x);
  expect(toastBox!.x + toastBox!.width).toBeLessThanOrEqual(shellBox!.x + shellBox!.width);
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  await expectUnobscuredEncounterHeader(page);
});

test("a stationary-completed report disappears from Open reports and only its cache is purged", async ({ page }) => {
  let completed = false;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route, []));
  await page.route("**/demo-open-calls.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      openCalls: completed ? openCalls.slice(1) : openCalls,
      completedReportIds: completed ? [openedAssignment.report.id] : [],
      refreshedAt: "2026-09-03T14:06:00.000Z"
    })
  }));
  await signIn(page);
  const section = page.getByRole("region", { name: "Open reports" });
  await expect(section.getByText(assignedCall.callNumber, { exact: true })).toBeVisible();
  await page.evaluate(({ completedId, openId }) => {
    localStorage.setItem(`open-triage:standard-encounter-v1:report:${completedId}`, "completed cache");
    localStorage.setItem(`open-triage:standard-encounter-v1:report:${openId}`, "open cache");
    localStorage.setItem("open-triage:unsynced-command:other", "unsynced");
  }, { completedId: openedAssignment.report.id, openId: openCalls[1].reportId });

  completed = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  await expect(section.getByText(assignedCall.callNumber, { exact: true })).toHaveCount(0);
  const completionNotice = section.getByRole("status");
  await expect(completionNotice).toContainText("completed on the stationary interface");
  await expect(completionNotice).toHaveClass(/transient-notice/);
  await page.getByRole("heading", { name: "Open reports" }).click();
  await expect(completionNotice).toHaveCount(0);
  const cached = await page.evaluate(({ completedId, openId }) => ({
    completed: localStorage.getItem(`open-triage:standard-encounter-v1:report:${completedId}`),
    open: localStorage.getItem(`open-triage:standard-encounter-v1:report:${openId}`),
    unsynced: localStorage.getItem("open-triage:unsynced-command:other")
  }), { completedId: openedAssignment.report.id, openId: openCalls[1].reportId });
  expect(cached).toEqual({ completed: null, open: "open cache", unsynced: "unsynced" });
});

test("completion discovered while a form is active stops editing and returns to the call list", async ({ page }) => {
  await page.route('**/api/reports/*/active',route=>route.fulfill({status:304}));
  await page.route('**/api/reports/*/signing-status',route=>route.fulfill({json:{status:'draft'}}));
  let completed = false;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route("**/demo-open-calls.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      openCalls: completed ? [] : openCalls.slice(0, 1),
      completedReportIds: completed ? [openedAssignment.report.id] : [],
      refreshedAt: "2026-09-03T14:06:00.000Z"
    })
  }));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify(openedAssignment)
  }));
  await signIn(page);
  await page.getByRole("button", { name: "Open call", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();

  completed = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  await expect(page.locator(".call-directory .transient-notice")).toContainText(/signed/i);
  await page.getByRole("heading", { name: "Open reports" }).click();
  await expect(page.locator(".call-directory .transient-notice")).toContainText(/signed/i);
  await expect(page.getByRole("heading", { name: "Timeline" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Open reports" })).toBeVisible();
  await expect(page.locator(".active-report-notice")).toHaveCount(0);
});

test("an Android-sized browser closes and reopens an edited call offline, then syncs it on reconnect", async ({ page, context }) => {
  await page.setViewportSize({ width: 393, height: 851 });
  const commandIds: string[] = [];
  let offline = false;
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await page.route(`**/api/calls/${assignedCall.id}/open`, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify(openedAssignment)
  }));
  await page.route(`**/api/reports/${openedAssignment.report.id}/draft-changes`, (route) => {
    if (offline) return route.abort("internetdisconnected");
    const command = route.request().postDataJSON() as { commandId: string; expectedRevision: number };
    commandIds.push(command.commandId);
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({
      id: openedAssignment.report.id, status: "draft", revision: command.expectedRevision + 1
    }) });
  });
  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Saving");
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 3_000 });

  offline = true;
  await context.setOffline(true);
  await page.getByRole("button", { name: "Add clinical note" }).click();
  await page.getByLabel("Note summary").fill("Care documented beyond the dead zone");
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Pending sync");
  await page.getByRole("button", { name: "Save & close" }).click();

  const cachedCard = page.getByRole("region", { name: "Open reports" }).locator(".open-report-card").filter({ hasText: assignedCall.callNumber });
  await expect(cachedCard).toContainText("Pending sync");
  await cachedCard.getByRole("button", { name: "Reopen report" }).click();
  await expectUnobscuredEncounterHeader(page);
  await expect(page.getByText("Care documented beyond the dead zone", { exact: true })).toBeVisible();
  await expect(page.locator(".active-report-notice")).toHaveAttribute("data-form-version-id", openedAssignment.report.formVersionId);
  const cache = await page.evaluate(() => JSON.parse(localStorage.getItem("open-triage:offline-reports-v1")!)[0]);
  expect(cache.ownerUserId).toBe(openedAssignment.report.documentingUserId);
  expect(cache.report.revision).toBe(1);
  expect(cache.workflowState).toBe("open");
  expect(cache.queuedChanges).toHaveLength(1);

  offline = false;
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".sync-status")).toHaveText("Saved", { timeout: 3_000 });
  expect(commandIds).toHaveLength(2);
  expect(commandIds[1]).not.toBe(commandIds[0]);
});


test("header language selector switches bundled languages and remembers the browser preference", async ({ page }) => {
  await page.route("**/demo-assigned-calls.json", (route) => fulfill(route));
  await signIn(page);
  const selector = page.locator(".language-trigger");
  await expect(selector).toHaveAccessibleName("Choose language");
  await selector.click();
  await expect(page.getByRole("menuitemradio")).toHaveText(["English✓", "Svenska"]);
  await page.getByRole("menuitemradio", { name: "Svenska" }).click();
  await expect(selector).toHaveAccessibleName("Välj språk");
  await expect(page.locator("html")).toHaveAttribute("lang", "sv");
  await page.reload();
  await expect(selector).toHaveAccessibleName("Välj språk");
  await selector.click();
  await page.getByRole("menuitemradio", { name: "English" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("Retry save rebuilds a rejected Populate against the latest clinician narrative", async ({ page }) => {
  test.skip(process.env.OPEN_TRIAGE_E2E_SERVER_MODE !== "true", "Requires the server-backed mock API configuration.");
  const { compiledValidationBundleSha256 } = await import("@open-triage/contracts");
  const { report } = openedAssignment;
  const bundle = { schemaVersion: 1 as const, languageVersion: "1.0.0" as const, validationVersionId: "test",
    catalogReleaseId: report.catalogReleaseId, rules: [] };
  const clinicalForm = {
    definition: { schemaVersion: 1, sections: [{ key: "narrative", fields: [{ key: "narrative", source: { kind: "nemsis", elementId: "eNarrative.01" } }] }] },
    catalogFields: { "eNarrative.01": { codeChoices: [], generation: { id: "eNarrative.01", base: "string", path: ["eNarrativeSection"],
      minimum: 0, maximum: 1, definition: { datatype: { constraints: {} }, valueSource: { kind: "scalar" } } } } },
    catalogGroups: { PatientCareReportGroup: { parentId: null }, eNarrativeSection: { parentId: "PatientCareReportGroup" } },
    validation: { versionId: "test", bundle, compiledSha256: compiledValidationBundleSha256(bundle) },
  };
  await installDemoDraft(page);
  await page.route(`**/api/calls/${assignedCall.id}/open`, route => route.fulfill({ json: {
    ...openedAssignment, report: { ...report, demoMutable: true, clinicalForm },
  } }));
  let document = report.document!;
  let attempts = 0;
  await page.route(`**/api/reports/${report.id}/active`, route => route.fulfill({ json: {
    reportId: report.id, reportRevision: attempts ? 1 : 0, dispatchRevision: 0,
    document, dispatchConflicts: [], dispatchCancellation: null,
  } }));
  await page.route(`**/api/reports/${report.id}/draft-changes`, async route => {
    attempts++;
    const command = route.request().postDataJSON();
    const group = command.groups.find((value: { groupId: string }) => value.groupId === "eNarrativeSection");
    expect(command.demoAction).toBe("populate");
    document = { ...report.document!, groups: [...report.document!.groups, { id: "eNarrativeSection", instances: [{
      instanceId: group.id, parentInstanceId: group.parentGroupInstanceId,
      elements: [{ id: "eNarrative.01", values: [{ kind: "scalar", occurrenceId: "server-narrative", value: "Fictional clinician narrative" }] }],
    }] }] };
    return route.fulfill({ status: 422, json: { message: "Invalid generated value" } });
  });
  await signIn(page);
  await page.getByRole("button", { name: "Open call" }).click();
  await expect(page.locator(".sync-status")).toHaveText("Saved");
  await page.getByRole("button", { name: "Populate", exact: true }).click();
  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(page.locator(".sync-status")).toHaveText("Saved");
  expect(attempts).toBe(1);
});
