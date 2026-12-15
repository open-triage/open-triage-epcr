# Local database-backed development

## First-time setup

Install Node.js (22.x from 22.13.0, or 24.11.0 and newer), a Docker engine or Docker Desktop, and the
[Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started).
The repository already contains `supabase/config.toml`; run all local Supabase
commands from the repository root. On WSL, enable Docker Desktop integration for
your distribution. The startup helper also supports `docker.exe` on `PATH`.

```sh
npm install
cp .env.example .env.local
supabase start
```

Configure `.env.local` with the PostgreSQL connection string and private installation
values. The default local database is `127.0.0.1:54322/postgres`. Set
`PATIENT_KEY_INSTALLATION_ID` to a UUID and `PATIENT_KEY_SECRET_BASE64` and
`AUTH_RATE_LIMIT_SECRET_BASE64` to distinct random 32-byte secrets encoded in base64.
Keep them in `.env.local`, which is ignored by Git. Root startup reads this file
directly; sourcing it first is unnecessary. Exported shell variables take precedence.

Apply the repository schema migrations with the private values
loaded in a subshell:

```sh
(
  set -a
  source ./.env.local
  set +a
  npm run migrate -w @open-triage/database
)
```

Generated NEMSIS analytics migrations use the same UTC timestamp ordering as
ordinary migrations. Generate them with `npm run generate:database` after adding
any schema migrations they depend on. The generator chooses a version after the
existing migration files, including when the local clock is behind. Commit the
generated SQL, mapping JSON, and migration-state JSON together.

The original analytics versions `30000000000001` and `30000000000002` were renamed
to `20260928233346` and `20261001173917` (their original commit times in UTC).
On an existing database, run the repository migration command above before using
Supabase CLI migration commands. It converts those two history entries under the
migration lock, preserves their recorded SQL and checksums, and does not execute
their SQL again. Fresh databases apply the renamed files in timestamp order.
The Supabase CLI alone does not perform this repository-specific history conversion.

The hospital integration baseline also accepts the complete, checksum-verified
set of original hospital migrations from development installations. The repository
runner preserves those records and skips the equivalent baseline SQL. Incomplete
or changed histories remain blocked; do not reset checksums to bypass the check.


For a local demonstration installation, create its ordinary organization using
the local Supabase Studio SQL editor at http://localhost:54323. This statement
preserves an existing organization:

```sql
insert into app_identity.organization (id, name, deployment_timezone)
values ('32000000-0000-4000-8000-000000000001', 'Demonstration EMS', 'UTC')
on conflict (id) do nothing;
```

Bootstrap the installation owner (which needs no organization ID) with a separate username and a password entered
at the prompt. Skip this step when the organization already has an owner; see the
[identity recovery runbook](identity-recovery.md) for existing-account recovery.

```sh
(
  set -a
  source ./.env.local
  set +a
  npm run identity:account -w @open-triage/api -- bootstrap-owner \
    --username local.owner \
    --display-name "Local Installation Owner" \
    --operator-id local-development-setup
)
```

Seed the fictional demo fixture after organization and owner setup. This explicit
fixture command loads its baseline catalog, form, and validation definitions:

```sh
(
  set -a
  source ./.env.local
  set +a
  npm run bootstrap:synthetic -w @open-triage/database
)
```

The fixture starts with username `demo` and password `opentriagedemo`. Repeating
bootstrap preserves existing passwords, account state, and owner-controlled role
assignments. Bootstrap creates neither an organization nor an owner. An empty
assigned-call list is valid; use the explicit dispatch ingestion command in the
[README](../../README.md) when you need a fictional assigned call.

## Import agency definitions

Opening an Admin editor and applying schema migrations do not import JSON files.
In Catalog, Forms, or Validation, select a JSON file in the import controls,
and click **Import selected file**. Imports create published agency versions;
activation remains a separate action. Publish or discard your draft before
importing. Files must match a published catalog available to the agency.

Files are read from the shared type folder under `defines/` and the selected
organization's `<type>/local/<organization-id>/` subdirectory, or the same layout
under `OPENTRIAGE_DEFINITIONS_ROOT` when configured. Hospital mappings use the
agency group's organization UUID. Legacy files directly under `local/` are not
discovered; see [definition storage and migration](../../defines/README.md).
Integration-test exports use temporary roots and never the application's local
definitions folders. The explicit
synthetic fixture setup commands above still seed their demonstration data.

## Daily startup

```sh
npm run dev
```

`npm run dev:local` and `bash scripts/dev-local.sh` use the same helper. It:

1. Loads `.env.local` and checks that web port 3000 and the API `PORT` (3001 by
   default) are available, without requiring `lsof`.
2. Connects to PostgreSQL and verifies a query, waiting up to 90 seconds for
   transient startup errors. Authentication/configuration errors fail immediately
   with an error code; connection credentials are not printed.
3. For a refused connection to a loopback database on port 54322, tries `docker`
   and then `docker.exe`. If necessary, it starts Docker Desktop and resumes the
   existing `supabase_db_<project_id>` container identified by `supabase/config.toml`.
   The container must publish port 54322. Hosted databases and other local ports
   use readiness checks without automatic Docker actions.
4. Starts the API/analytics watcher and Next.js as separate process groups.
   Private root configuration stays in the API; the web receives root
   `NEXT_PUBLIC_*` values with `PORT` removed and runs on port 3000.
5. Waits for both `GET /api/health` and the web page before printing “OpenTriage is
   ready”. HTTP startup has a 120-second deadline. Failure stops both groups and
   their watchers, so a failed startup does not leave a partial app running.

The helper resumes existing infrastructure. First-time container creation,
migrations, organization/owner setup, and demo seeding are explicit setup steps.
Ctrl+C stops app processes together and leaves the database running for reuse.

To check prerequisites without launching the app:

```sh
npm run dev -- --check
```

This also checks that app ports are free and may start Docker Desktop and the
existing database container. Use it before launching the app.

Open http://localhost:3000 for the landing page or http://demo.localhost:3000
for the demo agency. The API is at http://localhost:3001 by default.
Verify `curl --fail http://localhost:3001/api/health`, sign in, and confirm the
assigned-call screen loads. A successful demo login followed by a successful
`GET /api/calls/assigned` confirms the database workflow. API health alone confirms
service availability, not account or fixture readiness.

For custom portal addresses, set `WEB_ORIGIN` to the exact browser origin,
including any non-default port and omitting the trailing slash. Agency login
and credentialed CORS use the same active agency and group checks. Local
agency subdomains use the portal's protocol and port.

Send API commands as `application/json`. Session and installation endpoints
accept JSON bodies up to 32 KiB. Form-encoded logins are rejected.

### Android pairing on port 3000

Android pairing requires HTTPS. Configure `DEV_TLS_CERT_FILE`,
`DEV_TLS_KEY_FILE`, and (for a private development CA) `DEV_TLS_CA_FILE` in
`.env.local` with absolute paths to the server certificate, private key, and
public CA bundle. The certificate must cover the exact local hostnames used.
Run the normal `npm run dev`: the web and same-origin API are served at
`https://localhost:3000`. Existing HTTP links redirect to HTTPS on the same host
and port, including `http://demo.localhost:3000`. The helper sets the HTTPS application origin, verifies
readiness with the supplied CA, and automatically includes that public CA in
Android pairing files and QR codes. No separate pairing port is needed.
Set `OPEN_TRIAGE_PUBLIC_SITE_HOST=` to use the application directly at localhost
rather than the public landing page. Sign in again after changing scheme.

For a USB-connected phone with debugging authorized, run
`adb -s <phone-serial> reverse tcp:3000 tcp:3000` using the ADB server that owns
the USB connection. Generate a fresh Android pairing QR from the HTTPS site.
The rc6 APK accepts pairing codes with at most five minutes remaining; select
five minutes until using an APK with configurable-lifetime support.

## Manual startup

Make PostgreSQL ready first. Start the API in one terminal:

```sh
set -a
source ./.env.local
set +a
npm run dev -w @open-triage/api
```

Start the web in a separate terminal with public configuration only:

```sh
env -u PORT NEXT_PUBLIC_API_URL=http://localhost:3001 npm run dev -w @open-triage/web
```

Direct workspace commands bypass the root preflight and HTTP readiness checks.
If the API exhausts its connection retries while Nest's watcher remains open,
stop that workspace command, make PostgreSQL ready, and restart it.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Port 3000 or 3001 already in use | Stop the existing app supervisor with Ctrl+C, or inspect its health if you intended to reuse it. Do not launch a duplicate instance. |
| WSL reports that Docker is unavailable | Enable Docker Desktop integration for this distribution, or ensure the Windows `docker.exe` is on `PATH`. |
| Docker engine is unavailable | Start Docker Desktop or your Docker daemon manually and retry. Automatic Desktop startup requires the `docker desktop start` CLI command. |
| Existing Supabase database container is missing | Run `supabase start` from the repository root with Docker running, then retry. The helper does not create containers or install tools. |
| PostgreSQL is starting up (`57P03`) | The helper waits for recovery. If its deadline expires, inspect the project database container logs and resolve the startup failure. |
| Database authentication fails (`28P01`) | Correct the private `DATABASE_URL` credentials. Docker restart cannot fix a credential mismatch. |
| Schema or installation configuration is missing | Apply repository migrations and complete organization/owner setup, then run the idempotent fixture bootstrap. |
| Web renders but API is unavailable | Use root `npm run dev` so API readiness is checked. For manual startup, verify `/api/health` and restart the API after restoring PostgreSQL. |
| Demo credentials fail or the account has no capabilities | Check ordinary owner setup and account state. Bootstrap preserves existing passwords and roles; use the identity recovery runbook when a reset is needed. |

`npm test` runs the automated suite separately from app startup. Failed tests
should be investigated from their assertions; successful HTTP startup does not
mean the suite passed. Use `npm run test:workflow` for the startup regression
tests and other root workflow checks.

### Local agency subdomains

In development, `http://localhost:3000` serves the public landing page. Its demo
link opens `http://demo.localhost:3000`. Modern browsers resolve `*.localhost`
to loopback without a hosts-file entry. The existing fictional demonstration
organization uses `demo.localhost` while its configured hostname is empty.
Explicit agency hostname assignments take precedence.

For another agency, enter a subdomain such as `test` in Super-admin (with the
local default hostname suffix `localhost`), then open `http://test.localhost:3000`.
The browser uses the same subdomain on the API port, keeping agency cookies
separate. Only active, registered agencies are accepted; unknown subdomains do
not fall back to another agency. The HTTP origin allowance and landing-page
routing apply only in development. `http://localhost:3000/admin/` remains the
installation administration entry point.

With the local servers running, verify landing navigation, demo login, reload,
and cookie isolation with:

```sh
npx playwright test --config apps/web/playwright.local.config.ts
```

### Shared host routing

Use `NEXT_PUBLIC_API_URL=same-origin` in `.env.local` (replace the older
`http://localhost:3001` value). The development and local static servers share
one edge router: `/api/*` goes to the API with the original `Host`, cookies, and
request body; other requests go to the web app. The demo and production Helm
installations use the same paths. Agency subdomains therefore do not need a
separate API hostname or a different web build.

`npm run dev` derives the private API upstream from `PORT`, defaults the landing
host to `localhost`, and keeps the app on `demo.localhost:3000` or another
registered agency host. Set `OPEN_TRIAGE_PUBLIC_SITE_HOST` to another hostname,
or to an empty string to serve the app on every host.

For a local production-build check, build the web with
`NEXT_PUBLIC_API_URL=same-origin`, then run the static server separately from the
API:

```sh
OPEN_TRIAGE_API_UPSTREAM=http://127.0.0.1:3001 \
OPEN_TRIAGE_PUBLIC_SITE_HOST=localhost \
PORT=3000 npm start -w @open-triage/web
```

This server binds loopback and is intended for local artifact checks. Production
installations use the web image and Helm ingress with TLS. `npm start` does not
load root `.env.local` or start the API/database. Organization registration and
access checks still apply; DNS routing alone does not grant access to an agency.

## Continuous integration coverage

Every branch push and every pull request runs general application, browser,
database/API, scale, container, Helm and installation-configuration validation,
as well as the Android build and emulator workflow. Branch names and PR target
branches do not need to be added to workflow allowlists. Database validation is
called by the general workflow rather than starting a second event-triggered run.

Only successful pushes to `main` or manual runs from `main` can publish demo
images or deploy the demo. Feature validation has its own concurrency group so
it does not queue behind a deployment. Android release tag checks remain separate.

## Security checks

Pull requests and branch pushes run npm audit, scan both runtime images, and
check the Dockerfiles, installation pod and rendered example and production
charts. Android validation scans the resolved release libraries and Gradle
build plugins. Before demo deployment, CI pulls and rescans the published
images by digest and passes those digests to Helm. The **Security review**
workflow repeats the five checks on Mondays at 04:17 UTC and supports manual
runs.

The npm check fails on high or critical advisories. Trivy blocks high or
critical configuration findings and high or critical package vulnerabilities
with a published fix. Review unfixed and lower-severity findings in the full
JSON reports. Jobs retain reports and CycloneDX software bills of materials
for 30 days. A failed scan or incomplete inventory also needs investigation.

To reproduce the checks on Linux or WSL with Docker, use Helm 3.22.2 and
the [Android build prerequisites](android-development.md). The scanner
downloads its advisory database and caches it in `.local/trivy-cache`.

```sh
npm ci
npm audit --package-lock-only --ignore-scripts --audit-level=high
mkdir -p artifacts/security/npm
npm sbom --package-lock-only --sbom-format=cyclonedx > artifacts/security/npm/npm.cdx.json
docker build --pull --no-cache -f deploy/docker/api.Dockerfile -t open-triage-api:review .
docker build --pull --no-cache -f deploy/docker/web.Dockerfile -t open-triage-web:review .
npm run check:security -- api open-triage-api:review
npm run check:security -- web open-triage-web:review
npm run test:helm
npm run check:security -- config
npm run android:build
npm run check:security -- android
```

Find local reports in `artifacts/security/`. Trivy reads exported images and
public example manifests. Keep private installation values out of the reports.
The API check also runs Node in the read-only image with networking disabled.
Use `api/native-versions.json` to check Node.js, OpenSSL and sharp's embedded
libraries against vendor advisories. Check Android WebView, PostgreSQL, ingress
and cluster advisories against the versions running in each installation.

CodeQL uses GitHub's advanced setup for Actions, JavaScript/TypeScript and
Java on pull requests, main, and scheduled or manual reviews. Check repository
settings for conflicts with CodeQL default setup and enable Dependabot alerts
and security updates. Dependabot proposes weekly npm, Docker, Gradle and
Actions updates. Review the pinned Trivy image in `scripts/security-scan.mjs`
when upgrading scanners. Revisit the build-only constraints in
`android/settings.gradle` when updating Capacitor or the Android Gradle plugin.
Remove floors that the resolved build dependencies already satisfy, then
repeat the Android build and scan.

## Before pushing CI/CD fixes

Run `npm run check:ci` to run typechecking, lint, all unit tests, a production
same-origin build and browser smoke test, followed by database/API integration
and scale checks in a disposable PostgreSQL 15 container matching CI. Install
Playwright Chromium first (`npx playwright install chromium`). Docker must be
running. Refresh the disposable database image with `docker pull postgres:15`
when a security update is released. On WSL without a Linux Docker client, use
`DOCKER_COMMAND=docker.exe npm run check:ci`.

Audio uploads and tests use the system FFmpeg and FFprobe executables. Install
your distribution's maintained FFmpeg package (`sudo apt-get install ffmpeg` on
Debian or Ubuntu) and keep it current with system security updates. The API and
preflight use `PATH` unless you set `FFMPEG_PATH` or `FFPROBE_PATH` explicitly.

This command does not load `.env.local` or use the development database. The
browser unit suite tests unset, same-origin, and explicit API URL configurations.
The disposable database is removed on completion, including test failure.
Use this complete check rather than interpreting skipped database tests in
`npm test` as database validation.

OIDC draft transport regression tests use `openssl` to generate an ephemeral
local TLS CA and bind a non-loopback network interface. Install OpenSSL before
running `npm run check:ci`; the test CA is trusted only in its test child process.

The root unit suite compiles and runs a small Java regression for native reply
lifecycle races. On Linux, also install `logrotate` (for example,
`sudo apt-get install logrotate`) for the host logging regression; the preflight
checks its availability before application tests. Install JDK 21 or newer and set `JAVA_HOME`, or put `java` and
`javac` on `PATH`, before running `npm run check:ci`. Full Android toolchain setup
is documented in [Android connection development](android-development.md).

The shared startup guard checks the Node runtime before local readiness, CI
preflight, or API entry points load dependencies. The supported versions account
for TypeORM 1.x's Node requirements. Nest 12 uses ESM, so the compiled
CommonJS API needs the default `require(esm)` support [enabled by default from Node 22.12.0](https://nodejs.org/en/blog/release/v22.12.0).
Do not disable it with `--no-experimental-require-module` in CLI or `NODE_OPTIONS`;
the guard rejects that configuration with a clear runtime requirement message.

The root manifest overrides only the copy of `minimatch` pinned by Nest CLI
12.0.15. Remove that override when upgrading to a CLI with a patched dependency.
Verify with `npm ci`, `npm audit` and `npm run check:ci`, including the API build
that copies the PDF assets.

The root development helper also removes inherited server credential namespaces
from the web process, including OIDC, authentication throttling, patient keys,
offline recovery and PostgreSQL connection settings. This filtering applies even
when an older `.env.local` does not list a newly exported server key. The API keeps
those values; explicitly public `NEXT_PUBLIC_` settings and the derived local web
upstream remain available to the web process.

The API development command uses Nest to recompile API sources and Node watch mode
to reload imported workspace libraries after they are rebuilt. Rebuild contracts
with `npm run build -w @open-triage/contracts` after changing their source; the
running API then reloads those exports instead of retaining a stale module cache.

## Android development checks

For changes to the Android package, provisioning or shared native transport, also
run `npm run android:build` and `npm run android:test` before sending an implementation
PR. The latter uses two disposable synthetic installations and a booted Android 13+
emulator. Toolchain prerequisites and manual pairing are documented in
[Android connection development](android-development.md). These supplement
`npm run check:ci`; browser checks alone do not establish Android acceptance.

### Browser preflight resources

The deployment browser suite defaults to two Playwright workers. The full local
preflight can run alongside an Android emulator and isolated database/API checks;
using half the host logical CPU count can exhaust memory and stall otherwise
ordinary page creation and clicks. All browser cases and their existing timeouts
remain enabled. On an idle machine, an explicit Playwright `--workers` argument
can opt into greater parallelism. Reserve the documented browser server port
before running another full suite.

The Android upgrade-policy contract and its focused server/native checks are
documented in [Android upgrades](android-upgrades.md). The full preflight includes
the policy's actual PostgreSQL authorization and localized browser journey.
