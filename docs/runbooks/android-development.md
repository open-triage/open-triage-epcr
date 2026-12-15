# Android connection development

For the complete physical phone/tablet checkpoint and evidence record, see
[physical workflow acceptance](android-physical-acceptance.md). Component checks
below contribute to that record; emulator results do not complete it.

For Android Enterprise restrictions, policy transitions and vendor configuration
examples, see [managed connection configuration](android-managed-configuration.md).

Tickets 001–002 supply a development APK with the shared static web UI, import or
camera QR vehicle pairing and ordinary local sign-in. It uses Capacitor 8.6.0 and requires
Android 13 (API 33) or newer. This is a development identity
`org.opentriage.development`, signed with the developer's Android debug key;
it is not the production release/signing identity from ticket 013.

## Build and early checks

Install a [supported Node.js version](local-development.md#first-time-setup), JDK 21, Android command-line tools, platform 36,
build-tools 36.0.0 and platform-tools. Set `JAVA_HOME` and `ANDROID_HOME`.
Accept Android's SDK licenses with `sdkmanager --licenses`.

```sh
npm ci
npm run android:build
```

The command builds the shared static export with generic server routing, copies
it into Capacitor, runs native unit tests and Android lint, and produces
`android/app/build/outputs/apk/debug/app-debug.apk` plus the instrumentation APK.
It strips public web routing/demo environment overrides for this build. Customer
origins and certificates are provisioned after installation, never compiled into
the APK. Do not distribute a development build as a supported signed release.

Run the existing application preflight and the Android journey before a PR:

```sh
npm run check:ci
npm run android:test
```

`android:test` requires Docker, OpenSSL, [FFmpeg and FFprobe](local-development.md#before-pushing-cicd-fixes)
and an already booted Android 13+ emulator. The harness checks the audio tools
before starting a local API for recording tests.
For example, create an AVD from `system-images;android-33;google_apis;x86_64` and
start it with `emulator -avd <name> -no-snapshot -no-audio -gpu swiftshader_indirect`.
Wait for `adb shell getprop sys.boot_completed` to report `1`.
Set `ANDROID_SERIAL` when using a serial other than `emulator-5554`.
Hardware virtualization is strongly preferred; software emulation can take
several minutes to boot. Ports 9443 and 9444 must be free on the development host.

The harness creates a disposable PostgreSQL container and two independently
migrated installations, fictional administrators/clinicians and a short-lived
private test CA. It starts the real Nest APIs over HTTPS and installs the same
APK against each fixture. Instrumentation drives the shared file-input,
confirmation, local sign-in, assigned-calls and logout UI, then checks retained
pairing. It repeats the journey through the scanner plugin, using actual QR pixels
and the camera's QR-only decoder while substituting the camera frame result. This
also exercises the real Android camera permission denial, cancellation and retry.
The harness checks exactly one inventory addition per confirmed attempt and rejection of the consumed code, and
removes its container/fixtures afterward. It never reads `.env.local` or modifies
the developer's ordinary database/accounts. `--skip-build` reuses already built
artifacts for iteration. The Android GitHub workflow runs the same commands on
PRs to the feature branch and main.

## Manual import

1. Install the development APK with `adb install -r <apk>` or Android's installer.
2. In ordinary browser Admin, open the intended unit's Devices dialog and issue
   its pairing code (30-minute default, configurable by the administrator).
3. The server automatically includes its configured public CA bundle for private
   HTTPS. Platform-trusted HTTPS needs no bundled CA. Operators configure
   `PAIRING_CA_FILE` once; no certificate input is required in Admin.
4. Download the Android pairing file and transfer it through an approved channel.
   Import it inside the unconfigured APK before its selected expiry.
5. Review the server, organization, unit and administrator-selected installation name and
   explicitly confirm. Sign in using an ordinary existing local account.

The JSON contract is version 1 with exactly `origin`, `token`, `expiresAt`,
`caPem` and `version`. Maximum encoded size is 64 KiB and CA text is at most
48,000 characters. Only HTTPS origins and public CA certificates are accepted.
The server remains authoritative for the selected expiry and single-use code;
preview and download do not consume it. A failed preview does not change an
active connection. The first slice permits importing only into an unconfigured
APK; device reassignment is implemented in ticket 005.

## Camera pairing

In the unit's existing Devices dialog, choose
**Pair Android**. In a fresh APK, choose **Scan vehicle pairing QR**
and allow camera access. The decoded file enters the same destination preview and
explicit confirmation as import. The browser/PWA enrollment QR and link remain
available for their existing workflow; Android does not navigate to arbitrary
URLs found by its scanner.

Admin displays only the selected QR image. **Pair Android** and **Pair browser**
each issue a new code for their target. The browser link appears only for browser
pairing; Android offers a file download using the same code as its QR. This prevents a camera from preferring an unrelated browser QR
in the same frame. A newly issued code or changed target invalidates pending image renders.

The QR carries the same version-1 pairing fields, including the public CA,
in a compact `OTQ1:` transport envelope. It removes repeated JSON field names,
compresses the four-value tuple with zlib, and uses Base45 for QR alphanumeric
mode. The app expands and validates the original fields before preview; no
unauthenticated bootstrap download or weaker trust check is introduced. Legacy
JSON QR codes and JSON pairing files remain supported. Compact QR codes require
RC8 or later; RC7 and earlier can use the unchanged pairing file.

Both the original artifact and compact QR stay within the existing 2,048-byte
QR bound. The representative private-CA fixture drops from QR version 30 to 26,
with larger modules at the same 512px display size. Larger chains remain
available through the 64 KiB import path. Native expansion rejects malformed,
truncated, trailing and oversized compressed data before validating the tuple.

Camera frames are decoded in memory by pinned ZXing Android Embedded 4.3.0 with
ZXing core 3.5.4. Dense trust payloads can defeat finder search in one orientation;
the production decoder rotates actual cropped grayscale pixels through the four
orientations while retaining normal finder detection and error correction. Native
regressions cover independent payloads, all QR masks, practical image scales and
non-square YUV crops, so this category fails before emulator acceptance.
Scanning pauses when its activity pauses. Denial, cancellation, invalid
codes and unavailable cameras return to setup without consuming a code or changing
connection state. File import remains available when camera access is denied.

### Physical scanning checklist for ticket 019

Use synthetic accounts and record device, Android/WebView version, APK digest,
test environment, pass/fail and relevant non-secret evidence for each item.
Automated image/permission/plugin tests do not establish physical-camera acceptance.

- [ ] On the selected phone and tablet, install the same APK, display Admin's
  Android QR with a private-CA server and scan from another screen. Verify server,
  organization and unit in preview before explicitly naming/confirming enrollment.
- [ ] Repeat with a platform-trusted HTTPS server. Verify no Android Settings CA
  installation or server URL entry is needed for either path.
- [ ] Deny camera permission, retry, deny permanently, and revoke it in app
  settings. Verify localized states, usable file import and no enrollment side effect.
- [ ] Cancel with the scanner button and Android Back. Rotate, background/resume,
  and terminate/reopen the app before confirmation. Verify camera release and no
  inventory addition, lost authorization consumption or unintended confirmation.
- [ ] Scan then cancel preview and import the same still-valid file; repeat in
  the opposite order. Confirm once and verify exactly one new inventory entry.
- [ ] Exercise distant/close framing, phone/tablet orientation, enlarged text,
  glare, low light and a representative near-limit QR. Reject malformed,
  oversized, expired and consumed codes; keep import available for larger CA chains.
- [ ] Scan a browser enrollment QR, a different installation's code, and codes
  with an untrusted/expired/wrong-host TLS context. Verify rejection without
  redirecting credentials or changing active provisioning.
- [ ] Complete local sign-in, assigned calls and logout after pairing. Verify
  enrollment remains in inventory and clinician logout retains the device pairing.

## Connection and protection boundaries

The WebView stays at `https://localhost`, preserving protected storage and native
credentials. The startup gate mounts the application after its connection is
ready. Android and browsers share the [server UI update mechanism](android-ui-updates.md):
the worker caches public UI assets from the paired HTTPS server and defers reloads
while a report or unsaved editor is open. The APK includes only pairing/loading
code; first use requires a connection, and later offline use relies on the
cached server UI.

Same-origin `/api/` fetches cross a native plugin. The plugin owns a cookie jar
bound to the approved HTTPS origin and supplies that origin to the existing
server origin/agency checks. Normal CSRF and organization headers still apply.
It uses the platform hostname verifier and either platform trust or the supplied
CA roots, rejects redirects and restricts API paths and headers. Credentials
cannot be forwarded to a URL supplied by JavaScript. Session/installation cookies
are not returned to JavaScript or stored in localStorage; their vault uses
Android Keystore AES-GCM. Clinician logout clears the session cookie and retains
the installation cookie. Android backup and cleartext HTTP are disabled.

These slices validate pairing, scanning, protected work, managed settings and
local/OIDC authentication. See [Android authentication](android-authentication.md)
for the external-browser/native return strategy and independent browser CA
prerequisites. Generic API redirects remain rejected. Cross-agency handoff,
media, native downloads and comprehensive navigation have following tickets.
Emulator results do not substitute for the signing, actual MDM or physical-device
acceptance checkpoints in tickets 013 and 017–019.

## Protected work and foreground lifecycle

The native lifecycle adapter supplements WebView visibility. Assigned/open-report
refresh, report polling and queued text saves pause when the Activity pauses and
refresh or drain on resume. Already-started requests may settle; there is no
background service or promise of screen-locked synchronization. Shared browser
polling and authorization behavior remains in place.

Android uses the same Web Crypto, IndexedDB, Web Locks and storage-persistence
checks as the browser. Denied persistence is best-effort encrypted storage;
missing primitives are online-only, and an offline write failure pauses editing
without evicting pending ciphertext. No native report-key or plaintext report
store is introduced. The Android window uses `FLAG_SECURE` to exclude clinical
content from screenshots, screen recording and recents task snapshots. Application
backup and device-transfer exclusions remain enabled.

`npm run android:test` also seeds a published first-name form and real assigned
call using the committed catalog. The protected-work journey checks actual
Activity pause/resume, primitive and persistence fallback, radio disconnection,
reconnect synchronization, durable offline Save & close/reopen, write failure,
and host-issued `am force-stop` between phases. Offline relaunch exposes neither retained labels nor content. A second
clinician is denied the original recovery grant; the original clinician recovers
and synchronizes the encrypted pending edit online, retaining its original
report/form/catalog/validation pins. Restart, another clinician and authenticated
key restoration preserve the prior deadline; synchronizing the actual pending
edit follows the existing encrypted-write policy window and report expiry cap.
Unchanged browser recovery is separately checked to produce no new receipt or
deadline. API fixture startup
asserts that its explicit synthetic wrapping key is used, so a development fallback
cannot silently substitute for recovery configuration.

## Photo notes and binary media

Android uses the existing shared live-camera photo dialog, preview, rotation,
caption, timeline, thumbnails and full viewer. WebView camera requests use Android
runtime permission; denial keeps the localized recovery flow and text notes.
The pending permission request is serialized across the dialog’s transient
Activity pause/resume, so denial cannot automatically trigger another prompt.
Native Activity pause stops the live track, resume reacquires it, and late results
from a cancelled or paused capture cannot reopen the preview. Frames remain in
memory; previews and queued canonical photos use the existing encrypted protected
report store. No native camera file, gallery entry or backup copy is created.

The credentialed native connection carries request and response bytes as Base64
across the bridge, without decoding media as UTF-8. JSON and media share the same
origin, trust roots, cookie vault, managed-policy checks and redirect rejection.
Photo retrieval additionally rejects non-API and cross-origin locations in the
shared client and disables redirects in the browser. HEAD and 204/205/304 do not
buffer a body, even when representation Content-Length is present.

The current bridge caps decoded request and response wire bodies at 16 MiB to
bound simultaneous native/bridge/WebView copies. This supports the default 10 MiB
photo policy plus its JSON/Base64 command. Photo capture checks the encoded command
before staging an upload; a larger photo retains its encrypted preview and shows
localized retake guidance. A declared oversized response is rejected before its
body is read, and unknown-length bodies are bounded while reading. Future larger
media/download work must deliberately provide a bounded streaming path rather
than increasing this allocation ceiling without device acceptance.

Early `android:build` validation includes real TLS default-size binary round-trip,
invalid UTF-8 bytes, oversized response/request rejection and bodyless responses.
`android:test` captures a synthetic frame through the production shared camera
flow after actual permission denial/grant and Activity pause/resume, saves it
offline into encrypted report storage, then force-stops the live process. The
existing wrong-clinician and authorized recovery phases preserve ownership and
verify the recovered upload returns an exact hashed JPEG that decodes at its
expected dimensions. Physical image quality remains ticket 019 acceptance.

Automatic signing status, review-attention and EPS readers share the foreground
subscription with media draining. They start no new traffic during a paused
reconnect and refresh once per reader after resume without another connectivity
event. The early browser journey covers all three readers as well as delayed
permission denial and cancelled capture callbacks.

## Audio notes

The generic APK declares optional microphone hardware and requests Android microphone permission only when the clinician explicitly holds Record. Denial uses localized Android app-settings guidance; browser users retain browser-site guidance. Native pause, hidden pages, revoked tracks and withdrawn protected authority stop hardware tracks immediately. A permission grant that arrives after cancellation or pause cannot start a hidden recorder. Preview and authorized timeline/Stationary playback also stop on native pause, and an authorized download finishing after cancellation cannot start audio.

Recordings use monotonic elapsed time for the shared five-minute limit (clock changes do not extend it), 64 kbit/s capture and existing mono-AAC normalization, protected encrypted time slices, explicit interrupted-preview choice, queued upload and retry. The nominal capture is approximately 2.4 MB before JSON/Base64 overhead. Android validates the exact 16 MiB command limit before staging an upload; abnormal oversized capture stays an unsaved preview with localized shorter-recording guidance. No native audio file, plaintext clinical cache or backup is created. Blob playback URLs exist only in memory and are revoked on stop. Both photo and audio locations use the same approved API-path guard and reject redirects.

Encrypted previews carry a capture ID so callbacks from a discarded recorder cannot alter a new preview, even when timestamps are identical. Cancel waits for durable preview removal; Escape during recording first stops into an interrupted preview, while Cancel/Escape of that preview discards it. Existing encrypted previews without capture IDs remain readable and explicitly discardable. No recovery or reopening action requires renewed authentication while the login remains valid.

Early browser tests cover pause/revocation, delayed permission results, native denial in both languages, delayed playback, exact wire-size rejection, held-write cancellation and old-callback isolation. API tests contain real Chromium MediaRecorder WebM/MP4 synthetic tones and run actual FFmpeg normalization/full decode. Duration-less WebM uses a bounded decoded-duration probe. A real duration-less recording over five minutes must fail without truncation. Install the [system FFmpeg and FFprobe tools](local-development.md#before-pushing-cicd-fixes) before running the API tests.

The default emulator suite adds actual microphone denial/grant and a live WebView track, real MediaRecorder output, preview/Timeline/Stationary playback with advancing decoder time, paused reconnect with zero new API requests, and exact hashed mono-AAC after authorized upload. Saved offline audio joins the photo/text process-loss and ownership-isolation journey. A second independent fixture force-stops a live unfinished recorder after encrypted chunks are durable, revokes microphone permission while stopped, and requires explicit review of restored partial audio after authorized recovery. Physical microphone/speaker quality remains ticket 019.

The manifest includes both `RECORD_AUDIO` and Capacitor's required normal
`MODIFY_AUDIO_SETTINGS` permission. Early checks compare all installed WebView
media permission requests with the manifest. An interrupted canonical response
stream or brief radio loss keeps photo/audio verification retryable, even if
connectivity returns before rejection. Retries wait at least one second, respect
native foreground state, and read the acknowledged server copy without uploading
it again. URL, redirect, HTTP authorization and canonical MIME failures retain
their existing rejection boundaries.

Protected receipts and checkpoints obey the same foreground boundary. Pause does
not block local encrypted durability behind an older network reply. Resume drains
the latest committed revision and digest, without re-encrypting unchanged data or
repeating an acknowledged receipt just to create its checkpoint. Expiry, withdrawn
authorization and installation/session transitions keep their existing limits.
Browser regressions include held receipt/checkpoint replies and context changes;
the native journey interrupts a real online recorder and proves durable encrypted
bytes with zero new API requests while paused.

A future release using live WebM capture must declare and require the server
capability `audio-webm-live-v1` through the release compatibility contract before
distribution. Existing immutable release candidates are unchanged by this slice.

### Installation reassignment and interrupted confirmation

Current builds have no **Change installation** control on login, session or
connection-error screens. To change installations, synchronize pending work,
uninstall and reinstall the APK, then pair it with the intended vehicle. Uninstalling
clears the app's local data. An ordinary APK update retains the existing pairing.

The native transition protocol remains available for compatibility with earlier
APKs and recovery of already confirmed pairing attempts. In that protocol,
preview blocks old-context
requests and locks readable work. Cancel returns to the exact original connection
and its still-valid login; it cannot override changed or missing managed policy.
Confirm settles the shared encrypted-write boundary and signs out locally before
posting enrollment. Same-origin candidates carry installation authority only;
a different origin receives an empty cookie jar. The existing server registry
keeps the stable installation identity and immutable historical registrations for
same-server reassignment. No clinician cookie is copied to a candidate.

Before confirmation is sent, the native Keystore vault durably stores a random
256-bit attempt secret, the candidate connection and the exact request. These
values never enter WebView storage, pairing URLs or logs. If the response is lost
or the process dies, **Retry confirmed pairing** repeats that exact native request.
The server returns the same live registration and derived installation credential
for at most 15 minutes after its original commit. It does not renew that interval,
consume another code, rotate twice, create a personal session or revive a revoked
or replaced registration. The vault promotes the credential and removes its
journal in one encrypted commit. A definitive rejection of the first request clears its uncommitted journal so
a fresh pairing code can be imported. Unresolved or policy-conflicting journals keep
ordinary API calls blocked; contact the installation administrator if the retry
window has elapsed. Initial enrollment and ordinary browser enrollment retain
their existing authorization and expiry checks.

Each native bridge request includes an opaque runtime connection context that
changes on preview entry/cancel and promotion, including process restart. Old
queued requests and late responses cannot cross the binding change. Newly stored
protected ciphertext records also carry an opaque SHA-256 scope of their original server origin;
background recovery never advertises their handles to another server. Existing
unscoped ciphertext is retained. An authenticated legacy flat vault proves its
sole original server; its immutable opaque legacy scope is preserved atomically
through journal staging, promotion and future connection changes. Such records
are automatically offered only at that original server. Without that native
provenance, unscoped ciphertext is not automatically attributed to a new origin. An explicit report open can recover such a record only after an authorized
server grant and successful authenticated decryption. Recovery still requires the
original clinician's current valid login and the original recovery deadline.
Reassignment and revocation do not rewrite report ownership, pinned versions or
historical unit assignments.

`npm run android:test` includes the real protected-work reassignment scenario:
confirmed enrollment commits while the synthetic TLS fixture drops its response,
the host kills the live app process, the restarted app retries its encrypted
journal, and the inventory proves one rotation of the same installation identity.
It verifies the exact pending ciphertext survives, then revokes the pairing and
runs different-user denial and original-author recovery/synchronization. Synthetic
fault controls exist only in the test API launcher. `npm run check:ci` also covers
native preview/cancel, pending retry, origin-scoped handles and the existing
managed-policy and browser enrollment races.

## Production signing and upgrade checks

Production identity, custody, immutable artifact workflow and the real signed A/B
upgrade acceptance are documented in [Android releases](android-release.md).
Run `npm run android:validate:release` after `android:build` to catch release-only
build/signature regressions locally; the Android PR workflow runs this same early
check with a disposable key. Permanent-key distribution requires the separate
protected release workflow and actual signed upgrade evidence.


Android validation failures preserve bounded crash/runtime logs, application exit reasons, app memory and WebView version under `android/app/build/reports/android-failure/` before fixture/emulator teardown. These synthetic-emulator reports are included in the PR artifact for seven days. The collector excludes command arguments, screenshots, app files and bugreports; it redacts credential fields, known fixture secrets, URL queries, PEM blocks and long opaque values. Probe timeouts or collection failures never replace the original failing result, and instrumentation is never retried automatically.

Camera discovery records the active device without reopening its stream. Only an explicit camera cycle requests another device; duplicate native/document visibility notifications leave an already foregrounded stream running. Browser lifecycle coverage checks this before native acceptance.

## Shared Android navigation and layout

Android Back dismisses the system keyboard first. With a shared dialog open it
sends Escape through that dialog's React subtree, preserving recording,
permission, deletion and save guards. An unfinished recording stops into its
explicit Use/Cancel preview. Unsaved clinical entry dialogs require a discard
decision. Saving photo/text dialogs consume Back until their operation settles.
Back from review/checklist/sidebar returns to the current report; Back from the
report uses the same single-flight Save & close operation as its button. Failed
protected persistence keeps the editor open. At the call directory, Back returns
from a permitted alternate mode to Mobile, then backgrounds the existing task.
It never traverses WebView history or restores another identity's old page.

The first permitted clinical entry defaults to Mobile; the shared saved mode,
agency appearance and language apply on later entries. Android configuration
changes retain the current WebView realm, including an unfinished editor, while
system text scale updates WebView text zoom. Capacitor's system-bar/cutout insets
and explicit `adjustResize` keep the keyboard and system controls outside the
application viewport. The browser uses its existing responsive UI and the
`resizes-content` viewport policy. Long localized shared section headings wrap.
At short viewport heights, the shared clinical headers and action bars scroll
with the page so a keyboard or enlarged text cannot pin Save & close off-screen.

The early path remains `npm run check:ci`, `npm run android:build`, then
`npm run android:test -- --skip-build`. The browser preflight covers Back modal
capture, unmounted identity handlers, repeated Back during a held encrypted
write, unsaved-entry confirmation, and English/Swedish Admin settings on phone,
short enlarged-text and tablet layouts with accessibility checks. The native
report journey adds trusted-touch keyboard entry, hardware Back, real rotation,
150% system text size and an actual emulator tablet resize. It checks the same
JS realm and persisted field, then Back/reopen under the existing valid login.
The native checks restore display changes in Java `finally`; both host entry
points also capture the exact previous display override, font scale and rotation
settings and restore them in their outer `finally`, including after an Android
process crash. Early tests verify default/unset and custom values and all-setting
restore attempts when an individual command fails. Native checks measure the
Save & close bounds and hit target in landscape, with the keyboard open and on
the tablet-sized display.
The audio process-loss fixture first exercises hardware Back into an interrupted
preview, explicitly cancels it, and starts a fresh live recorder before process
termination. Existing foreground assignment/sync and bundled-UI checks still run.

For slice 019, repeat on an actual supported phone and tablet using fictional
reports and the intended agency palette/language. Record device/OS/WebView/APK
versions and evidence for each result:

| Check | Expected evidence |
| --- | --- |
| Open an old call under a current login | Existing session opens it without another authentication prompt. |
| Edit a field, rotate both ways, resize/split screen | Same value and report remain; server acknowledgement or encrypted pending revision proves persistence. |
| Keyboard in a clinical dialog and long Admin settings | First Back hides the keyboard; Save/Cancel stay reachable by scrolling, with focus visible. |
| Back during recording, preview, deletion and a slow save | Recording stops into explicit choice; cancellation/deletion/save use their ordinary guards and settle once. |
| Back from a report and reopen | Exact saved/pending value returns; persistence failure leaves the editor open. |
| Largest supported text size, display cutout and gesture/three-button navigation | Text remains readable and all required controls reachable in portrait/landscape and English/Swedish. |
| Background/foreground and a server web deployment | Assignments and eligible sync refresh; shared UI updates wait for the report/editor to close, and the cached UI remains usable offline. |
| User/agency switch, expired or revoked session | Old identity/history cannot reappear; ordinary current authorization remains enforced. |

Emulator and browser results do not establish physical keyboard, cutout, OEM
Back gestures, microphone or tablet acceptance. Store those slice-019 results
separately from automated evidence.

The APK manifest removes only AndroidX EmojiCompat's automatic downloadable-font initializer; other local Startup components remain. Both debug and production builds check the actual merged manifests, and the native startup test verifies that this app initializer stays disabled. This does not prevent the OS-selected WebView from independently fetching provider fonts. See [Android's initializer configuration](https://developer.android.com/reference/androidx/emoji2/text/EmojiCompatInitializer).

The old Google-APIs emulator fixture ships WebView109, whose default font prefetch can bind the clinical process to Google Play Services' font provider. Captured `ApplicationExitInfo` and ActivityManager evidence showed Android killing that process when the provider died, even with the app initializer excluded. The default and signed-upgrade harnesses therefore scope a supported font profile to **isolated qemu userdebug/eng emulators with the evidenced WebView109**: only `PrefetchAndroidFonts` and `GMSCoreEmoji` are disabled; verbose logging proves the effective startup settings. Conflicting existing flags, physical/production Android images, symlinks and unsupported WebView generations fail before mutation. The original flag file's exact bytes, mode or absence are restored after success, clinical failure or setup failure; restoration failure fails acceptance. No APK production flags, TLS/origin checks, permissions, Google packages or clinical assertions change. The native probe checks actual provider acquisition and records the startup PID; the harness preserves effective flag evidence in `android/app/build/reports/android-font-profile/`.

This fixture control uses Chromium's [documented userdebug command line](https://github.com/chromium/chromium/blob/109.0.5414.74/android_webview/docs/commandline-flags.md) and the two entries in its [supported feature list](https://github.com/chromium/chromium/blob/109.0.5414.74/android_webview/java/src/org/chromium/android_webview/common/ProductionSupportedFlagList.java). It does not establish stock production WebView/GMS behavior: physical-device and regional-provider acceptance remains ticket019. Failed tests are never retried automatically. Failure artifacts also record provider exit reasons and package events so an external provider update/death is distinguishable from a Java assertion, app crash or emulator-host death.

## Android agency acceptance

The complete default `npm run android:test` journey includes the two-origin
agency handoff after ordinary protected-work and managed-configuration coverage,
before native OIDC. For focused diagnosis only, build the API and APK and run
`npm run android:test -- --skip-build --agency-only`. This does not replace the
complete default acceptance gate.

Before the emulator run or whole preflight, run the handoff and existing minimal
native-runtime consumers against the production web build. This catches shared
runtime-gate imports and native mock contract regressions at the earlier browser
stage (and includes the server-mode agency header):

```sh
npm run test:deployment -w @open-triage/web -- android-agency-handoff.spec.ts android-managed-config.spec.ts android-audio-layout.spec.ts android-reassignment.spec.ts session-agency-header.spec.ts
```

The command builds the API before starting its browser fixture; run it before
native fixtures start using `apps/api/dist`, never concurrently with them.

The fixture uses two real HTTPS API processes sharing one disposable database.
A registered `https://127.0.0.1` target is reached through a temporary ADB
reverse from device port 443 to the existing host fixture port 9444, with the
normal loopback IP certificate SAN and approved private CA. Packaged WebView
assets remain at the virtual `https://localhost` asset origin: Java
HTTPS requests reach the API, while WebView navigation reloads only bundled
assets. The original reverse map is captured and restored exactly. No new
container proxy, hostname verifier or trust bypass is installed.

The ordinary synthetic clinician creates genuine protected pending work before
logging out. A separately authenticated, already eligible installation superuser
cannot read that clinician's report, and performs the agency transition without
acquiring its author/unit/agency or original device credential. The test exercises
an untrusted target CA before source issuance, an actual live-process kill after
private preparation, cancellation preserving a still-valid source login, a
a consume response body interrupted after real target cookie headers without replay,
a completed promotion held before JavaScript delivery with an orphan handoff marker,
bundled restart and validated completion without sign-in, explicit original pairing and original
clinician recovery at the fixed deadline, and managed-origin conflict before any
target request. A bounded fixture-only 503 response holds the synthetic report's
draft writes; all authentication, handoff and protected receipt/key requests use
the real API. This fixture behavior is absent from the production API entry point.

The setup also retains a real previous clinician's public identity snapshot, signs
in as the authorized installation owner, then reloads bundled JavaScript with
that stale snapshot and an inert CSRF value. Only the sealed native continuation
and fresh server authorization may restore the current owner. The old protected
record must remain byte-for-byte unchanged and unreadable. Where supported, a
test-only document-start observer records bounded result/context enums; its exact
origin handler is removed afterward. This proves fresh-JavaScript startup, while
the later handoff phases exercise process death separately. Browser coverage also
checks key-settlement failure and superseded generation/context replies. A stale
public identity veto was independently reproduced; it does not establish the
cause of every earlier intermittent cold-start failure.

Native plugin responses and listener events use `LifecycleBoundPlugin`: settlement runs on the UI thread, checks the owning WebView at execution, and closes before worker cancellation when the Activity is destroyed. An ordinary pause keeps pending replies valid. This avoids Chromium109's `JsReplyProxy` worker-to-UI race, where destruction can clear the pointer between its initial check and deferred native call. Network authorization and durable pending-work outcomes keep their existing boundaries.

The early Android tests compile the actual reply gate and reproduce the original queue/pointer race before checking live and destroyed delivery. The current-APK startup instrumentation includes `NativeReplyLifecycleTest`: an instrumentation-only plugin registers on the real MainActivity before creation, holds success/error/events until after close, verifies callback disposal, and proves pause/resume and replacement-Activity live delivery. It adds no production bridge endpoint and does not alter immutable upgrade-candidate instrumentation.


### Authorized PDF inspection and export

The shared signing and Review screens keep their existing server permissions,
media-readiness checks, versions and valid-login behavior. In the APK, PDF
inspection uses the platform renderer instead of a WebView PDF iframe. It accepts
only the existing versioned report PDF API resources, with a fresh server-current
principal and the private native cookie, origin, agency and managed-policy context.
No reauthentication prompt or session renewal is added.

Preview bytes stay in an opaque app-private no-backup temporary file, outside
the FileProvider paths. One page is rendered at a time, bounded to four million
pixels; the existing 10 MiB / 500-page document limits remain enforced. Native
controls follow the selected English/Swedish language and agency accent. Closing,
real backgrounding, expiry or context loss clears the document. The maximum
preview lifetime is ten minutes, capped by the original server/cookie expiry.
The original request's elapsed-realtime deadline includes device sleep and
cannot be renewed by rendering or export. A trusted server Date bounds remaining
session time despite client clock skew; a subsequent wall-clock rollback or
forward expiry closes the preview permanently.
While visible, the native surface also serializes `/api/sessions/current`
reassessment on resume and every 30 seconds, matching the shared session gate.
A 401/403 or changed principal, cookie, agency membership, capabilities or
workspace closes the document. Connection failures retain only the original
deadline. A pending request can delay detection by its bounded network/queue
time; this is not an immediate remote object-revocation notification. Reload and
Save still authorize the exact PDF resource again.
Cold MainActivity startup deletes only owned stale preview files before mounting
the credentialed WebView; old memory-only document handles cannot reopen them.

Save PDF uses Android's user-selected document destination. After the picker
returns, the app fetches and authorizes the exact document again before copying
any bytes, checks authority throughout the copy and cancels a partial destination
on failure. Closing immediately revokes preview authority and pixels, while an
in-flight export retains its granting Activity asynchronously until stream close
and partial-document cleanup settle; no terminal result is published first.
The picker receives no application cookies, API URLs or private
preview URI. A completed user-chosen export is retained as an explicit download;
closing a preview does not delete that export or retain its URI permission.

Run `npm run android:build` with the documented SDK/JDK prerequisites, then
`npm run android:test:pdf -- --skip-build` on an exclusively reserved emulator.
The focused check uses the actual platform renderer and a host force-stop of a
live preview, then verifies cold cleanup, session/expiry/background boundaries
and rejection of its old handle. It closes a real renderer handle to exercise
the visible failure and explicit Retry path, verifies a fresh authorized load
and a new renderer, and checks the page count after recovery. It also uses the real system document picker to
save fresh authorized synthetic bytes, checks that an explicit download survives
private preview cleanup, then genuinely selects it again with Open Document in
the separate test APK. That consumer checks the granted provider and selected document metadata,
unique filename, type, exact length and fresh-byte hash before deleting only the test export under
its live user grant. Read and cleanup failures are reported independently. A real
picker/held-worker Back case proves immediate revocation and deletion before
releasing the destination grant. It cancels the picker
without fetching a document. It never clears the application's clinical or
enrollment data. The full `npm run android:test` journey includes these checks.
The early `node --test tests/android-pdf.test.mjs tests/android-live-instrumentation.test.mjs`
checks reject incomplete/crashed instrumentation and a preparation process that
exits before the host-kill checkpoint. Native JVM tests cover PDF route/byte and
authority bounds, cancellation races and partial-export cleanup.

For focused diagnosis of the shared signing and Review path, run
`npm run android:test -- --skip-build --pdf-clinical-only` with the same exclusive
emulator, PostgreSQL and SDK prerequisites. This reuses the real protected-report
recovery, photo/audio, signing, PDF failure/Retry, server scope and revocation
journey. It deliberately omits the standalone PDF components, pairing, managed,
TLS rotation, agency and OIDC journeys and cannot be combined with another scope.
The complete default run remains required for acceptance. Test-only bounded
receipts prove that the registered application's actual native dispatch consumed
the report-scoped injected PDF503 before Retry; they retain no request options,
cookies, CSRF values or PDF bytes.

### Canonical HTTPS handoff fixture routing

The agency fixture uses registered `https://127.0.0.1` with strict private-CA and
hostname validation. Its temporary reverse listener therefore needs device port
443. On an explicitly leased disposable emulator, opt in with
`OPEN_TRIAGE_ANDROID_ALLOW_SCOPED_ADBD_ROOT=1 npm run android:test -- --skip-build`.
The Android workflow supplies this opt-in for its disposable Google APIs image.
The helper rejects physical/non-debuggable/production devices, probes the bind
before Docker/database/app mutation and elevates only adbd when permission is
required. Existing reverse listeners must be released before a daemon restart.
The installed app remains its ordinary Android UID; startup instrumentation proves
that it is not root. No TLS checks, CA stores or application permissions change.
Cleanup restores the exact original port-443 mapping and daemon UID, with bounded
reconnection and verification; restoration failure fails acceptance. Focused
`--agency-only` uses the same guard. Early fake-ADB regressions run with
`node --test tests/android-scoped-adbd-root.test.mjs tests/android-scoped-reverse.test.mjs`.
