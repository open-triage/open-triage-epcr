import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { load } from "js-yaml";

import { deploymentValues } from "../scripts/demo-deployment-values.mjs";

const workflowPath = new URL("../.github/workflows/demo-validation.yml", import.meta.url);
const valuesPath = new URL("../deploy/helm/open-triage/values.yaml", import.meta.url);
const apiTemplatePath = new URL("../deploy/helm/open-triage/templates/api.yaml", import.meta.url);
const webTemplatePath = new URL("../deploy/helm/open-triage/templates/web.yaml", import.meta.url);
const sha = "0123456789abcdef0123456789abcdef01234567";

function identity(component) {
  return {
    component,
    tag: `ghcr.io/open-triage/open-triage-${component}:${sha}`,
    digest: `sha256:${(component === "api" ? "a" : "b").repeat(64)}`,
    architecture: "linux/amd64",
    sourceCommit: sha,
  };
}

test("deployment values come only from a verified image manifest", () => {
  const manifest = {
    schemaVersion: 1,
    sourceCommit: sha,
    images: { api: identity("api"), web: identity("web") },
  };

  assert.deepEqual(deploymentValues(manifest, { owner: "open-triage", sha }), {
    "api-repository": "ghcr.io/open-triage/open-triage-api",
    "api-tag": sha,
    "api-digest": manifest.images.api.digest,
    "web-repository": "ghcr.io/open-triage/open-triage-web",
    "web-tag": sha,
    "web-digest": manifest.images.web.digest,
  });
  assert.throws(
    () => deploymentValues({ ...manifest, images: { ...manifest.images, api: identity("web") } }, { owner: "open-triage", sha }),
    /wrong image for api/,
  );
  assert.throws(
    () => deploymentValues({ ...manifest, images: { ...manifest.images, web: { ...identity("web"), digest: "" } } }, { owner: "open-triage", sha }),
    /digest/,
  );
  assert.throws(
    () => deploymentValues({ ...manifest, sourceCommit: "f".repeat(40) }, { owner: "open-triage", sha }),
    /source commit/,
  );
});

test("deployment follows image publication and uses serialized, scoped DOKS access", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  const deploy = workflow.slice(workflow.indexOf("  deploy-demo:"));

  assert.match(workflow, /^concurrency:\n  group: .*'demo-deployment'/m);
  assert.match(workflow, /^  cancel-in-progress: false$/m);
  assert.match(deploy, /^    needs: \[publish-image-manifest, installation-config\]$/m);
  assert.match(deploy, /^    environment: demo$/m);
  assert.match(deploy, /^    permissions:\n      contents: read$/m);
  assert.match(deploy, /token: \$\{\{ secrets\.DIGITALOCEAN_ACCESS_TOKEN \}\}/);
  assert.match(deploy, /kubeconfig save .*--expiry-seconds 1800/);
  assert.doesNotMatch(deploy, /scripts\/provision-demo-workload-secrets\.sh/);
  assert.doesNotMatch(deploy, /KUBE_CONFIG|KUBECONFIG_DATA/);
});

test("deployment verifies the run manifest and uses a bounded atomic Helm rollout", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  const deploy = workflow.slice(workflow.indexOf("  deploy-demo:"));

  assert.match(deploy, /name: demo-deployment-images-\$\{\{ inputs\.deployment_revision \|\| github\.sha \}\}/);
  assert.match(deploy, /node scripts\/demo-deployment-values\.mjs/);
  for (const safeguard of ["--atomic", "--cleanup-on-fail", "--wait", "--timeout 10m"]) {
    assert.ok(deploy.includes(safeguard), `missing Helm safeguard: ${safeguard}`);
  }
  assert.match(deploy, /--values "\$\{\{ runner\.temp \}\}\/installation\/installation\.values\.json"/);
  assert.match(deploy, /api\.image\.tag="\$\{\{ steps\.images\.outputs\.api-tag \}\}"/);
  assert.match(deploy, /web\.image\.tag="\$\{\{ steps\.images\.outputs\.web-tag \}\}"/);
  assert.match(deploy, /api\.image\.digest="\$\{\{ steps\.images\.outputs\.api-digest \}\}"/);
  assert.match(deploy, /web\.image\.digest="\$\{\{ steps\.images\.outputs\.web-digest \}\}"/);
  assert.match(deploy, /kubectl logs "\$pod"[\s\S]*--follow --pod-running-timeout=9m/);
  assert.match(deploy, /helm_status=\$\?/);
  assert.match(deploy, /exit "\$helm_status"/);
});

test("deployment snapshots operator settings and PR checks validate them before merging", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  const config = workflow.slice(workflow.indexOf("  installation-config:"), workflow.indexOf("  publish-images:"));
  const deploy = workflow.slice(workflow.indexOf("  deploy-demo:"));
  assert.match(config, /environment: demo/);
  assert.match(config, /vars\.DEMO_INSTALLATION_VALUES/);
  assert.match(config, /node scripts\/installation-values\.mjs/);
  assert.match(config, /helm lint[\s\S]*helm template/);
  assert.match(deploy, /needs\.installation-config\.outputs\.snapshot-name/);
  assert.equal((workflow.match(/--values deploy\/helm\/open-triage\/installation\.example\.values\.yaml/g) ?? []).length, 2);
  assert.doesNotMatch(workflow, /--reuse-values|demo-reference|pool-6inz100pf|demo\.opentriage\.org/);
});

test("manual redeploy accepts only a full revision reachable from main", async () => {
  const workflow = await readFile(workflowPath, "utf8");

  assert.match(workflow, /^      deployment_revision:$/m);
  assert.match(workflow, /\[\[ "\$DEPLOYMENT_REVISION" =~ \^\[0-9a-f\]\{40\}\$ \]\]/);
  assert.match(workflow, /git merge-base --is-ancestor "\$DEPLOYMENT_REVISION" origin\/main/);
});

test("one-replica demo deployments explicitly allow replacement downtime", async () => {
  const [values, apiTemplate, webTemplate] = await Promise.all([
    readFile(valuesPath, "utf8"),
    readFile(apiTemplatePath, "utf8"),
    readFile(webTemplatePath, "utf8"),
  ]);

  assert.equal((values.match(/strategy: Recreate/g) ?? []).length, 2);
  assert.match(apiTemplate, /strategy:\n    type: \{\{ \.Values\.api\.strategy \}\}/);
  assert.match(webTemplate, /strategy:\n    type: \{\{ \.Values\.web\.strategy \}\}/);
});

test("deployment fails unless the public HTTPS smoke verification passes", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  const deploy = workflow.slice(workflow.indexOf("  deploy-demo:"));
  const rollout = deploy.indexOf("helm upgrade --install");
  const smoke = deploy.indexOf("node scripts/demo-smoke-test.mjs");

  assert.ok(rollout >= 0 && smoke > rollout, "public smoke verification must follow the rollout");
  assert.match(deploy, /uses: actions\/setup-node@v7[\s\S]*node-version: 22/);
  assert.match(deploy, /DEMO_WEB_URL: \$\{\{ needs\.installation-config\.outputs\.web-url \}\}/);
  assert.match(deploy, /DEMO_API_URL: \$\{\{ needs\.installation-config\.outputs\.api-url \}\}/);
  assert.doesNotMatch(deploy, /continue-on-error/);
});

test("the demo web image is built with only its public API location", async () => {
  const workflow = await readFile(workflowPath, "utf8");
  assert.match(workflow, /NEXT_PUBLIC_API_URL=same-origin/);
  assert.doesNotMatch(workflow, /INSTALLATION_SETTINGS_BASELINE/);
});

test("live browser journeys use the deployed revision and agency origin after successful rollout", async () => {
  const job = load(await readFile(workflowPath, "utf8")).jobs["public-demo-workflows"];
  assert.deepEqual(job.needs, ["deploy-demo", "installation-config"]);
  assert.equal(job.steps[0].with.ref, "${{ inputs.deployment_revision || github.sha }}");
  const run = job.steps.find(step => step.run === "npm run test:public-demo -w @open-triage/web");
  assert.equal(run.env.DEMO_WEB_URL, "${{ needs.installation-config.outputs.web-url }}");
  assert.equal(job["continue-on-error"], undefined);
  assert.equal(run["continue-on-error"], undefined);
});
