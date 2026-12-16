package org.opentriage.development;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name = "OpenTriageConnection")
public class OpenTriageConnectionPlugin extends LifecycleBoundPlugin {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile TrustedConnection active;
    private TrustedConnection candidate;
    private JSONObject pairing;
    private JSONObject pendingTrustArtifact;
    private TrustedConnection pendingTrustCandidate;
    private long pendingTrustRevision = -1;
    private volatile String pendingOutcome;
    private ConnectionVault vault;
    private boolean loaded;
    private volatile JSONObject pendingEnrollment;
    private volatile JSONObject pendingHandoff;
    private volatile boolean replacing;
    private volatile String connectionContext = java.util.UUID.randomUUID().toString();
    private ManagedConfiguration management;
    private BroadcastReceiver restrictionReceiver;
    private final ManagedPolicyRevision revisions = new ManagedPolicyRevision();
    private final Object policyLock = new Object();
    private final ExecutorService policyObserver = Executors.newSingleThreadExecutor();
    private volatile boolean destroyed;
    private volatile String pdfCookieIdentity = "";
    private void initialize() throws Exception {
        if (!loaded) {
            vault = new ConnectionVault(getContext()); active = vault.read(); pendingEnrollment = vault.pending(); pendingHandoff = vault.pendingHandoff();
            if (management == null) management = new ManagedConfiguration(getContext());
            sampledPolicy(); loaded = true;
        }
    }
    @Override protected void onReplyRealmReady() {
        super.onReplyRealmReady();
        management = new ManagedConfiguration(getContext());
        restrictionReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) { refreshManagement(); }
        };
        getContext().registerReceiver(restrictionReceiver, new IntentFilter(Intent.ACTION_APPLICATION_RESTRICTIONS_CHANGED), Context.RECEIVER_NOT_EXPORTED);
    }
    private void refreshManagement() {
        if (destroyed) return;
        policyObserver.execute(() -> {
            try {
                var observed = sampledPolicy(); // Observe changes even while a request occupies the connection executor.
                TrustedConnection retained = active;
                var effectiveObserved = pairingPolicy(observed, retained);
                // A blocked policy must lock readable UI immediately, not wait behind an in-flight HTTP request.
                if (effectiveObserved.blocked() && !destroyed) notifyListeners("configurationChanged", statePayload(effectiveObserved, retained));
                if (destroyed) return;
                executor.execute(() -> {
                    if (destroyed) return;
                    try {
                        initialize(); var effective = pairingPolicy(sampledPolicy(), active);
                        if (effective.blocked() || candidate != null && effective.managed() && !effective.matches(candidate)) { candidate = null; pairing = null; }
                        if (effective.blocked() || pendingTrustCandidate != null && effective.managed() && !effective.matches(pendingTrustCandidate)) { pendingTrustCandidate = null; pendingTrustArtifact = null; }
                        if (!destroyed) notifyListeners("configurationChanged", connectionState());
                    } catch (Exception ignored) {
                        JSObject failed = new JSObject(); failed.put("configured", false); failed.put("managed", true); failed.put("blocked", true); failed.put("managedStatus", "unavailable");
                        if (!destroyed) notifyListeners("configurationChanged", failed);
                    }
                });
            } catch (Exception ignored) { /* Every credential operation independently fails closed. */ }
        });
    }
    private ManagedConnectionPolicy.State sampledPolicy() throws Exception {
        synchronized (policyLock) {
            var state = management.refresh(); revisions.observe(state); return state;
        }
    }
    @Override protected void handleOnResume() { refreshManagement(); super.handleOnResume(); }
    private ManagedConnectionPolicy.State pairingPolicy(ManagedConnectionPolicy.State raw, TrustedConnection retained) throws Exception { return replacing || pendingEnrollment != null ? raw : raw.forConnection(retained); }
    private ManagedConnectionPolicy.State policy() throws Exception { return sampledPolicy().forConnection(active); }
    private JSObject connectionState() throws Exception {
        TrustedConnection retained = active;
        return statePayload(pairingPolicy(sampledPolicy(), retained), retained);
    }
    private JSObject statePayload(ManagedConnectionPolicy.State policy, TrustedConnection retained) throws Exception {
        JSObject result = new JSObject(); result.put("configured", retained != null && !policy.blocked() && pendingEnrollment == null && !replacing && !handoffInterrupted());
        result.put("handoffPending", handoffInterrupted());
        result.put("handoffComplete", handoffCanResume());
        result.put("connectionContext", connectionContext); result.put("replacementPending", pendingEnrollment != null);
        if (pendingEnrollment != null) {
            result.put("pendingOrigin", pendingEnrollment.getJSONObject("candidate").getString("origin"));
            if (pendingOutcome != null) result.put("pendingOutcome", pendingOutcome);
        }
        result.put("managed", policy.managed()); result.put("managedStatus", policy.status()); result.put("blocked", policy.blocked());
        if (retained != null) { result.put("origin", retained.origin); result.put("storageScope", NativeConnectionIdentity.storageScope(retained.origin)); }
        if (vault != null) { String legacyScope = vault.legacyStorageScope(); if (legacyScope != null) result.put("legacyStorageScope", legacyScope); }
        if (policy.origin() != null) result.put("managedOrigin", policy.origin());
        if (policy.context() != null) result.put("managedContext", policy.context());
        return result;
    }
    private boolean handoffCanResume() {
        if (pendingHandoff == null || active == null) return false;
        try { NativeAgencyHandoff.resumeDestination(pendingHandoff, active); return true; }
        catch (Exception noNewSession) { return false; }
    }
    private boolean handoffInterrupted() { return pendingHandoff != null && (!pendingHandoff.optString("phase").equals("prepared") || !connectionContext.equals(pendingHandoff.optString("context"))); }
    private void allowed(TrustedConnection connection) throws Exception {
        var policy = policy();
        if (policy.blocked()) throw new ManagedFailure("MANAGED_BLOCKED");
        if (policy.managed() && !policy.matches(connection)) throw new ManagedFailure("MANAGED_CONFLICT");
    }
    private long allowedCandidate(TrustedConnection connection) throws Exception {
        synchronized (policyLock) {
            var policy = sampledPolicy();
            if (policy.blocked()) throw new ManagedFailure("MANAGED_BLOCKED");
            if (policy.managed() && !policy.matches(connection)) throw new ManagedFailure("MANAGED_CONFLICT");
            return revisions.current();
        }
    }
    private TrustedConnection.Reply candidateRequest(TrustedConnection connection, String path, String method, JSONObject headers, String body) throws Exception {
        long generation = allowedCandidate(connection);
        var reply = connection.request(path, method, headers, body);
        if (destroyed || Thread.currentThread().isInterrupted() || generation != allowedCandidate(connection)) throw new ManagedFailure("MANAGED_BLOCKED");
        return reply;
    }
    private void compatibleApi(TrustedConnection connection, boolean candidate) throws Exception {
        var response = candidate ? candidateRequest(connection, "/api/health", "GET", new JSONObject(), null)
            : managedRequest(connection, "/api/health", "GET", new JSONObject(), null);
        if (response.status() != 200) throw new IllegalStateException("Server status unavailable");
        NativeApiCompatibility.require(new JSONObject(response.body()));
    }
    private void compatibleCandidate(TrustedConnection connection) throws Exception {
        allowedCandidate(connection); compatibleApi(connection, true);
    }
    private TrustedConnection.Reply managedRequest(TrustedConnection connection, String path, String method, JSONObject headers, String body) throws Exception {
        return managedRequestBytes(connection, path, method, headers, body == null ? null : body.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }
    private TrustedConnection.Reply managedRequestBytes(TrustedConnection connection, String path, String method, JSONObject headers, byte[] body) throws Exception {
        allowed(connection);
        long generation = revisions.current();
        var reply = connection.requestBytes(path, method, headers, body, installedVersion());
        if (destroyed || Thread.currentThread().isInterrupted()) throw new IllegalStateException("Runtime closed");
        allowed(connection);
        if (generation != revisions.current()) throw new ManagedFailure("MANAGED_BLOCKED");
        return reply;
    }
    private static class ManagedFailure extends Exception {
        final String code;
        ManagedFailure(String code) { this.code = code; }
    }
    private static class EnrollmentFailure extends Exception {
        final String code;
        EnrollmentFailure(String code) { this.code = code; }
    }
    private interface Operation { JSObject run() throws Exception; }
    private void execute(PluginCall call, Operation operation) {
        withReplyRealm(call, () -> {
            if (!approvedUiOrigin()) { rejectCall(call, "Unapproved UI origin", "CONNECTION_FAILED"); return; }
            executor.execute(() -> {
                try {
                    if (destroyed) throw new IllegalStateException("Runtime closed");
                    initialize(); resolveCall(call, operation.run());
                }
                catch (ManagedFailure error) {
                    try { if (!destroyed) notifyListeners("configurationChanged", connectionState()); } catch (Exception ignored) { /* The request already fails closed. */ }
                    rejectCall(call, "Managed connection requires attention", error.code);
                }
                catch (EnrollmentFailure error) { rejectCall(call, "Pending enrollment requires attention", error.code); }
                catch (NativeApiCompatibility.Incompatible error) { rejectCall(call, "android.serverUpgradeRequired", "SERVER_INCOMPATIBLE"); }
                catch (Exception error) {
                    if (handoffInterrupted()) { try { notifyListeners("configurationChanged", connectionState()); } catch (Exception ignored) { /* Native journal still blocks traffic. */ } }
                    rejectCall(call, "Connection or pairing failed", ConnectionFailure.code(error));
                }
                finally {
                    try { pdfCookieIdentity = active == null ? "" : NativePdfContract.cookie(active.saved()); }
                    catch (Exception invalid) { pdfCookieIdentity = ""; }
                }
            });
        });
    }
    private long installedVersion() throws Exception {
        return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).getLongVersionCode();
    }
    @PluginMethod public void version(PluginCall call) { execute(call, () -> {
        JSObject result = new JSObject(); result.put("versionCode", installedVersion());
        result.put("versionName", getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName);
        result.put("androidApiLevel", android.os.Build.VERSION.SDK_INT);
        android.content.pm.PackageInfo webView = android.webkit.WebView.getCurrentWebViewPackage();
        if (webView != null) result.put("webViewVersion", webView.versionName);
        return result;
    }); }
    @PluginMethod public void state(PluginCall call) { execute(call, () -> {
        return connectionState();
    }); }
    private static final class PdfFailure extends Exception {
        final int status; final String code;
        PdfFailure(int status, String code) { this.status = status; this.code = code; }
    }
    boolean pdfConnectionCurrent(TrustedConnection connection, String context) {
        return !destroyed && connection != null && active == connection && !replacing
            && pendingEnrollment == null && pendingHandoff == null && context.equals(connectionContext);
    }
    private NativePdfContract.Authority pdfAuthority(TrustedConnection connection, JSONObject headers) throws Exception {
        compatibleApi(connection, false);
        var reply = managedRequest(connection, "/api/sessions/current", "GET", headers, null);
        vault.write(connection);
        pdfCookieIdentity = NativePdfContract.cookie(connection.saved());
        if (reply.status() != 200) throw new PdfFailure(reply.status(), "pdf.unavailable");
        return NativePdfContract.authority(new JSONObject(reply.body()), connection.saved(), headers.getString("x-organization-id"), System.currentTimeMillis(),reply.headers());
    }
    @PluginMethod public void closePdf(PluginCall call) {
        withReplyRealm(call, () -> { NativePdfSessions.close(this, call.getString("operationId", "")); resolveCall(call); });
    }
    @PluginMethod public void openPdf(PluginCall call) {
        withReplyRealm(call, () -> {
        if (!approvedUiOrigin()) { rejectCall(call, "Unapproved UI origin", "CONNECTION_FAILED"); return; }
        String id = call.getString("operationId", "");
        try { NativePdfSessions.begin(this, id); }
        catch (Exception invalid) { rejectCall(call, "PDF unavailable", "CONNECTION_FAILED"); return; }
        execute(call, () -> {
            boolean launched = false;
            try {
                String path = call.getString("path", ""), context = call.getString("connectionContext", "");
                JSONObject headers = call.getObject("headers", new JSObject()); NativePdfContract.request(path, headers);
                TrustedConnection connection = active;
                if (!pdfConnectionCurrent(connection, context) || !NativePdfSessions.pending(this, id)) throw new IllegalStateException("PDF context unavailable");
                long requestWall = System.currentTimeMillis(), requestElapsed = android.os.SystemClock.elapsedRealtime();
                var original = pdfAuthority(connection, headers); long policyRevision = revisions.current();
                pdfCookieIdentity = original.cookie();
                var lifetime = new NativePdfLifetime(requestWall,requestElapsed,original.remainingMillis(),System::currentTimeMillis,android.os.SystemClock::elapsedRealtime);
                java.util.function.BooleanSupplier current = () -> pdfConnectionCurrent(connection, context) && policyRevision == revisions.current() && original.cookie().equals(pdfCookieIdentity)
                    && lifetime.current() && NativePdfSessions.alive(this, id);
                if (!current.getAsBoolean()) throw new IllegalStateException("PDF operation cancelled");
                var initial = managedRequest(connection, path, "GET", headers, null); vault.write(connection);
                if (initial.status() != 200) {
                    String code = "pdf.unavailable";
                    try {
                        String candidateCode = new JSONObject(initial.body()).optString("code");
                        if (java.util.Set.of("pdf.media-unavailable", "pdf.media-decode-failed", "pdf.media-too-large", "pdf.audio-metadata-unavailable", "pdf.amendment-evidence-unavailable", "pdf.invalid-version", "pdf.definitions-unavailable", "pdf.unsupported-text", "pdf.too-large").contains(candidateCode)) code = candidateCode;
                    } catch (Exception ignored) { /* Never forward arbitrary server prose or clinical content. */ }
                    throw new PdfFailure(initial.status(), code);
                }
                NativePdfContract.bytes(initial.status(), initial.headers(), initial.bytes());
                if (!NativePdfContract.cookie(connection.saved()).equals(original.cookie())) throw new IllegalStateException("PDF identity changed");
                NativePdfSessions.Loader loader = () -> {
                    var task = new java.util.concurrent.FutureTask<byte[]>(() -> {
                        if (!current.getAsBoolean()) throw new IllegalStateException("PDF context ended");
                        long freshRequestElapsed = android.os.SystemClock.elapsedRealtime();
                        var fresh = pdfAuthority(connection, headers);
                        if (!NativePdfContract.sameAuthority(original,fresh)) throw new IllegalStateException("PDF identity changed");
                        lifetime.shorten(freshRequestElapsed,fresh.remainingMillis());
                        if (!current.getAsBoolean()) throw new IllegalStateException("PDF context ended");
                        var reply = managedRequest(connection, path, "GET", headers, null); vault.write(connection);
                        NativePdfContract.bytes(reply.status(), reply.headers(), reply.bytes());
                        if (!current.getAsBoolean() || !NativePdfContract.cookie(connection.saved()).equals(original.cookie())) throw new IllegalStateException("PDF context ended");
                        return reply.bytes();
                    });
                    executor.execute(task);
                    try { return task.get(90, java.util.concurrent.TimeUnit.SECONDS); }
                    catch (Exception failure) { task.cancel(true); throw failure; }
                };
                var session = NativePdfSessions.create(getContext(), this, id, lifetime, current, loader);
                session.refresher = () -> {
                    var task = new java.util.concurrent.FutureTask<Void>(() -> {
                        if (!current.getAsBoolean()) throw new NativePdfSessions.Revoked();
                        long refreshStarted=android.os.SystemClock.elapsedRealtime();
                        NativePdfContract.Authority fresh;
                        try { fresh=pdfAuthority(connection,headers); }
                        catch(PdfFailure denied) {
                            if(denied.status==401||denied.status==403)throw new NativePdfSessions.Revoked();
                            throw denied;
                        } catch(IllegalArgumentException|org.json.JSONException|IllegalStateException|java.time.DateTimeException invalid) {throw new NativePdfSessions.Revoked();}
                        if(!current.getAsBoolean() || !NativePdfContract.sameAuthority(original,fresh))throw new NativePdfSessions.Revoked();
                        lifetime.shorten(refreshStarted,fresh.remainingMillis());
                        if(!current.getAsBoolean())throw new NativePdfSessions.Revoked();
                        return null;
                    });
                    executor.execute(task);
                    try { task.get(90,java.util.concurrent.TimeUnit.SECONDS); }
                    catch(java.util.concurrent.ExecutionException failure) {
                        if(failure.getCause() instanceof NativePdfSessions.Revoked)throw new NativePdfSessions.Revoked();
                        throw failure;
                    } catch(Exception unavailable) {task.cancel(true);throw unavailable;}
                };
                session.cache(initial.bytes());
                try (var parsed = new android.graphics.pdf.PdfRenderer(android.os.ParcelFileDescriptor.open(session.preview(), android.os.ParcelFileDescriptor.MODE_READ_ONLY))) {
                    if (parsed.getPageCount() < 1 || parsed.getPageCount() > 500) throw new IllegalStateException("PDF page bound");
                }
                var opened = new java.util.concurrent.CountDownLatch(1);
                var failure = new java.util.concurrent.atomic.AtomicReference<Exception>();
                withReplyRealm(call, () -> {
                    try {
                        session.requireCurrent();
                        Intent intent = new Intent(getActivity(), NativePdfActivity.class).putExtra("document", id)
                            .putExtra("save", "save".equals(call.getString("action"))).putExtra("language", call.getString("language", "en"))
                            .putExtra("accent", call.getString("accent", ""));
                        getActivity().startActivity(intent);
                    } catch (Exception error) { failure.set(error); }
                    finally { opened.countDown(); }
                });
                if (!opened.await(10, java.util.concurrent.TimeUnit.SECONDS) || failure.get() != null) throw new IllegalStateException("PDF viewer unavailable");
                launched = true;
                JSObject result = new JSObject(); result.put("opened", true); result.put("status", 200); return result;
            } catch (PdfFailure error) {
                JSObject result = new JSObject(); result.put("opened", false); result.put("status", error.status); result.put("code", error.code); return result;
            } finally { if (!launched) NativePdfSessions.close(this, id); }
        });
        });
    }
    @PluginMethod public void reconcileTransition(PluginCall call) { execute(call, () -> {
        if (active == null || pendingEnrollment != null || pendingHandoff != null || replacing || !connectionContext.equals(call.getString("connectionContext"))) throw new IllegalStateException("Installation transition is not settled");
        String purpose = call.getString("purpose", "");
        if (!purpose.equals("enrollment") && !purpose.equals("logout")) throw new IllegalArgumentException("Unknown transition purpose");
        allowed(active); long revision = revisions.current();
        // A browser launch can outlive the JS barrier. Retain only the return
        // that native code journaled for this exact abandoned authentication.
        String authenticationGeneration = call.getString("authenticationGeneration");
        if (!purpose.equals("logout") || authenticationGeneration == null ||
            !NativeAuthentication.ownsTransition(vault.pendingAuthentication(), authenticationGeneration)) {
            vault.pendingAuthentication(null);
        }
        if (purpose.equals("logout")) { vault.clearPersonalContinuation(); active = active.installationOnly(); vault.write(active); }
        allowed(active);
        if (revision != revisions.current()) throw new ManagedFailure("MANAGED_BLOCKED");
        connectionContext = java.util.UUID.randomUUID().toString();
        return connectionState();
    }); }
    @PluginMethod public void preview(PluginCall call) { execute(call, () -> {
        if (pendingEnrollment != null || active != null && !replacing) throw new IllegalStateException("Use installation reassignment");
        candidate = null; pairing = null;
        JSONObject artifact = TrustedConnection.artifact(call.getString("artifact", ""), System.currentTimeMillis());
        TrustedConnection next = active == null ? new TrustedConnection(artifact.getString("origin"), artifact.getString("caPem")) : active.enrollmentCandidate(artifact.getString("origin"), artifact.getString("caPem"));
        long generation = allowedCandidate(next);
        compatibleApi(next, true);
        TrustedConnection.Reply current = candidateRequest(next, "/api/installations/current", "GET", new JSONObject(), null);
        if (current.status() != 200) throw new IllegalStateException("Connection failed");
        if (generation != allowedCandidate(next)) throw new ManagedFailure("MANAGED_BLOCKED");
        TrustedConnection.Reply response = candidateRequest(next, "/api/installations/preview", "POST", new JSONObject().put("content-type", "application/json").put("x-installation-enrollment", "1"), new JSONObject().put("token", artifact.getString("token")).toString());
        if (response.status() != 201 && response.status() != 200) throw new IllegalStateException("Pairing rejected");
        JSONObject preview = new JSONObject(response.body());
        JSObject result = new JSObject(); result.put("origin", next.origin);
        for (String key : new String[]{"organizationName", "unitName", "callSign"}) result.put(key, preview.getString(key));
        result.put("installationName", preview.optString("installationName", preview.getString("unitName")));
        artifact.put("reassign", new JSONObject(current.body()).optBoolean("enrolled", false));
        // Keep policy observation live during network I/O. Only publication of
        // the preview and the final revision check share the observer lock.
        synchronized (policyLock) {
            if (generation != allowedCandidate(next)) throw new ManagedFailure("MANAGED_BLOCKED");
            candidate = next; pairing = artifact;
        }
        return result;
    }); }
    @PluginMethod public void confirm(PluginCall call) { execute(call, () -> {
        if (pendingEnrollment != null || active != null && !replacing || candidate == null || pairing == null || !Boolean.TRUE.equals(call.getBoolean("confirmInstallation"))) throw new IllegalStateException("Confirmation required");
        JSONObject artifact = new JSONObject(pairing.toString()); artifact.remove("reassign");
        TrustedConnection.artifact(artifact.toString(), System.currentTimeMillis());
        String name = NativeEnrollmentAttempt.normalizedName(call.getString("name", ""));
        if (name.isEmpty() || name.length() > 100 || name.matches("(?s).*[\\x00-\\x1f\\x7f].*")) throw new IllegalArgumentException("Installation name required");
        allowedCandidate(candidate);
        byte[] secret = new byte[32]; new java.security.SecureRandom().nextBytes(secret);
        String attempt = android.util.Base64.encodeToString(secret, android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP | android.util.Base64.NO_PADDING);
        JSONObject body = new JSONObject().put("token", pairing.getString("token")).put("name", name).put("confirmInstallation", true).put("attempt", attempt);
        if (pairing.optBoolean("reassign")) body.put("reassign", true);
        JSONObject prepared = new JSONObject().put("candidate", candidate.saved()).put("body", body).put("createdAt", System.currentTimeMillis());
        TrustedConnection retained = active == null ? null : active.installationOnly();
        vault.stage(retained, prepared); active = retained; pendingEnrollment = prepared; connectionContext = java.util.UUID.randomUUID().toString();
        vault.pendingAuthentication(null);
        return finishEnrollment(true);
    }); }
    private JSObject finishEnrollment(boolean firstRequest) throws Exception {
        if (pendingEnrollment == null) throw new IllegalStateException("No pending enrollment");
        TrustedConnection next = TrustedConnection.restore(pendingEnrollment.getJSONObject("candidate"));
        long generation = allowedCandidate(next);
        pendingOutcome = null;
        if (!firstRequest) {
            TrustedConnection recovered = NativeEnrollmentAttempt.resultConnection(pendingEnrollment, System.currentTimeMillis());
            var proof = candidateRequest(recovered, "/api/installations/current", "GET", new JSONObject(), null);
            if (proof.status() != 200) throw new EnrollmentFailure("ENROLLMENT_UNAVAILABLE");
            JSONObject observed = new JSONObject(proof.body());
            if (observed.optBoolean("enrolled")) {
                JSONObject installation = observed.getJSONObject("installation");
                for (String key : new String[]{"id","installationId","organizationId","unitId"}) if (!installation.getString(key).matches("[a-fA-F0-9-]{36}")) throw new EnrollmentFailure("ENROLLMENT_UNAVAILABLE");
                allowedCandidate(recovered);
                if (generation != revisions.current()) throw new ManagedFailure("MANAGED_BLOCKED");
                return promoteEnrollment(recovered);
            }
        }
        var response = candidateRequest(next, "/api/installations/enroll", "POST", new JSONObject().put("content-type", "application/json").put("x-installation-enrollment", "1"), pendingEnrollment.getJSONObject("body").toString());
        if (response.status() != 201 && response.status() != 200) {
            pendingOutcome = readPendingOutcome(next);
            throw new EnrollmentFailure("not-committed".equals(pendingOutcome) ? "ENROLLMENT_NOT_COMMITTED" : "ENROLLMENT_UNAVAILABLE");
        }
        allowedCandidate(next);
        if (generation != revisions.current()) throw new ManagedFailure("MANAGED_BLOCKED");
        return promoteEnrollment(next);
    }
    private JSObject promoteEnrollment(TrustedConnection next) throws Exception {
        // The proved credential and journal removal share one encrypted durable commit.
        vault.promote(next); active = next; pendingEnrollment = null; replacing = false; candidate = null; pairing = null;
        pendingTrustArtifact = null; pendingTrustCandidate = null; pendingOutcome = null;
        connectionContext = java.util.UUID.randomUUID().toString();
        return connectionState();
    }
    private String readPendingOutcome(TrustedConnection original) throws Exception {
        var outcome = candidateRequest(original, "/api/installations/enrollment-outcome", "POST", new JSONObject().put("content-type", "application/json").put("x-installation-enrollment", "1"), pendingEnrollment.getJSONObject("body").toString());
        if (outcome.status() != 200 && outcome.status() != 201) return "unavailable";
        String status = new JSONObject(outcome.body()).optString("status");
        return java.util.Set.of("not-committed","pending","result-unavailable","unavailable").contains(status) ? status : "unavailable";
    }
    @PluginMethod public void previewPendingTrust(PluginCall call) { execute(call, () -> {
        if (pendingEnrollment == null) throw new IllegalStateException("No pending enrollment");
        pendingTrustArtifact = null; pendingTrustCandidate = null;
        JSONObject artifact = TrustedConnection.artifact(call.getString("artifact", ""), System.currentTimeMillis());
        JSONObject original = pendingEnrollment.getJSONObject("candidate");
        if (!artifact.getString("origin").equals(original.getString("origin"))) throw new IllegalArgumentException("Pending enrollment origin cannot change");
        // The artifact supplies trust only: its token never replaces the confirmed intent.
        new TrustedConnection(artifact.getString("origin"), artifact.getString("caPem"));
        TrustedConnection proposed = TrustedConnection.restore(new JSONObject(original.toString()).put("caPem", artifact.getString("caPem")));
        allowedCandidate(proposed);
        // Before explicit trust confirmation, send only the fresh artifact's
        // bootstrap authority, never the original pending installation cookie.
        TrustedConnection probe = new TrustedConnection(proposed.origin, proposed.caPem);
        var response = candidateRequest(probe, "/api/installations/current", "GET", new JSONObject(), null);
        if (response.status() != 200) throw new IllegalStateException("Connection failed");
        var fresh = candidateRequest(probe, "/api/installations/preview", "POST", new JSONObject().put("content-type", "application/json").put("x-installation-enrollment", "1"), new JSONObject().put("token", artifact.getString("token")).toString());
        if (fresh.status() != 200 && fresh.status() != 201) throw new IllegalStateException("Fresh trust artifact unavailable");
        pendingTrustCandidate = proposed; pendingTrustArtifact = artifact;
        pendingTrustRevision = revisions.current();
        JSObject result = new JSObject(); result.put("origin", proposed.origin);
        result.put("trustFingerprint", ManagedConnectionPolicy.context(proposed.origin, proposed.caPem));return result;
    }); }
    @PluginMethod public void confirmPendingTrust(PluginCall call) { execute(call, () -> {
        if (pendingEnrollment == null || pendingTrustCandidate == null || pendingTrustArtifact == null || !Boolean.TRUE.equals(call.getBoolean("confirmTrust"))) throw new IllegalStateException("Trust confirmation required");
        TrustedConnection.artifact(pendingTrustArtifact.toString(), System.currentTimeMillis());allowedCandidate(pendingTrustCandidate);
        if (pendingTrustRevision != revisions.current()) throw new ManagedFailure("MANAGED_BLOCKED");
        JSONObject updated = NativeEnrollmentAttempt.replaceTrust(pendingEnrollment, pendingTrustCandidate.origin, pendingTrustCandidate.caPem);
        // Body/token/attempt/original cookie, original creation time and legacy proof remain unchanged.
        vault.stage(active, updated);pendingEnrollment = updated;pendingTrustCandidate = null;pendingTrustArtifact = null;pendingOutcome = null;
        connectionContext = java.util.UUID.randomUUID().toString();return connectionState();
    }); }
    @PluginMethod public void abandonUncommittedEnrollment(PluginCall call) { execute(call, () -> {
        if (pendingEnrollment == null || !Boolean.TRUE.equals(call.getBoolean("confirmAbandon"))) throw new IllegalStateException("Explicit confirmation required");
        pendingOutcome = null;
        String proved = readPendingOutcome(TrustedConnection.restore(pendingEnrollment.getJSONObject("candidate")));
        pendingOutcome = proved;
        if (!proved.equals("not-committed")) throw new EnrollmentFailure("ENROLLMENT_UNAVAILABLE");
        vault.promote(active);pendingEnrollment = null;pendingOutcome = null;pendingTrustCandidate = null;pendingTrustArtifact = null;candidate = null;pairing = null;replacing = true;
        connectionContext = java.util.UUID.randomUUID().toString();return connectionState();
    }); }
    @PluginMethod public void resumeEnrollment(PluginCall call) { execute(call, () -> finishEnrollment(false)); }
    /** Check pairing independently of personal login, including while the sign-in screen is open. */
    @PluginMethod public void refreshInstallation(PluginCall call) { execute(call, () -> {
        if (!connectionContext.equals(call.getString("connectionContext"))) throw new IllegalStateException("Installation changed");
        if (active == null || !active.requiresInstallation() || pendingEnrollment != null || pendingHandoff != null || replacing) return connectionState();
        var response = managedRequest(active, "/api/installations/current", "GET", new JSONObject(), null);
        if (NativeInstallationStatus.requiresPairing(response.status(), response.body())) {
            // Persist before replying so process death cannot reopen the revoked workspace.
            vault.pendingAuthentication(null);
            vault.promoteHandoff(null);
            active = null; candidate = null; pairing = null; replacing = false;
            connectionContext = java.util.UUID.randomUUID().toString();
        } else vault.write(active);
        return connectionState();
    }); }
    @PluginMethod public void beginReplacement(PluginCall call) { execute(call, () -> {
        if (pendingEnrollment != null || pendingHandoff != null) throw new IllegalStateException("Resolve the pending transition first");
        // Shared UI has settled encrypted writers before this native boundary.
        replacing = true; candidate = null; pairing = null; connectionContext = java.util.UUID.randomUUID().toString();
        return connectionState();
    }); }
    @PluginMethod public void cancel(PluginCall call) { execute(call, () -> { if (pendingEnrollment != null) throw new IllegalStateException("Resolve confirmed enrollment first"); candidate = null; pairing = null; replacing = false; connectionContext = java.util.UUID.randomUUID().toString(); return connectionState(); }); }
    @PluginMethod public void request(PluginCall call) { execute(call, () -> {
        if (active == null || pendingEnrollment != null || replacing || handoffInterrupted()) throw new IllegalStateException("Pairing required");
        String requestedContext = call.getString("connectionContext");
        if (!connectionContext.equals(requestedContext)) throw new IllegalStateException("Installation changed");
        allowed(active);
        long generation = revisions.current();
        String path = call.getString("path", "");
        if (path.equals("/api/sessions") || (path.equals("/api/sessions/current") && call.getString("method", "GET").equals("DELETE"))) {
            vault.clearPersonalContinuation();
            vault.pendingAuthentication(null); vault.stageHandoff(active, null); pendingHandoff = null;
        }
        if ((path.equals("/api/sessions") || path.startsWith("/api/sessions/")) &&
            !(path.equals("/api/sessions/current") && call.getString("method", "GET").equals("DELETE"))) compatibleApi(active, false);
        var response = managedRequestBytes(active, path, call.getString("method", "GET"), call.getObject("headers", new JSObject()), TrustedConnection.decodeRequestBody(call.getString("bodyBase64")));
        if (destroyed || Thread.currentThread().isInterrupted()) throw new IllegalStateException("Runtime closed");
        allowed(active);
        if (generation != revisions.current()) throw new ManagedFailure("MANAGED_BLOCKED");
        if (!connectionContext.equals(requestedContext)) throw new IllegalStateException("Installation changed");
        boolean persisted = false;
        // The cookie and minimal continuation must be durable before JavaScript
        // sees authentication succeed. WebView localStorage is not a commit boundary.
        if (response.status() >= 200 && response.status() < 300 &&
            (path.equals("/api/sessions") || path.equals("/api/sessions/password") || path.equals("/api/sessions/current/continuation") ||
                path.equals("/api/sessions/current") && call.getString("method", "GET").equals("GET"))) {
            JSONObject body = new JSONObject(response.body());
            if (path.equals("/api/sessions/current/continuation")) body.put("csrfToken", call.getObject("headers", new JSObject()).optString("x-csrf-token", ""));
            if (body.has("csrfToken") && body.has("user")) { vault.savePersonalContinuation(active, body); persisted = true; }
        }
        if (!persisted) vault.write(active);
        JSObject result = new JSObject(); result.put("status", response.status()); result.put("headers", response.headers()); result.put("bodyBase64", response.bodyBase64()); return result;
    }); }
    @PluginMethod public void resumePersonalSession(PluginCall call) { execute(call, () -> {
        JSObject result = new JSObject();
        if (active == null || pendingEnrollment != null || pendingHandoff != null || replacing || vault.pendingAuthentication() != null) {
            result.put("unavailable", true); return result;
        }
        if (!connectionContext.equals(call.getString("connectionContext"))) throw new IllegalStateException("Installation changed");
        allowed(active);
        compatibleApi(active, false);
        JSONObject continuation = vault.personalContinuation();
        if (!NativePersonalContinuation.matches(continuation, active)) { vault.clearPersonalContinuation(); if(continuation != null)result.put("unavailable",true); return result; }
        JSONObject session = NativePersonalContinuation.resume(continuation, active, csrf -> managedRequest(active, "/api/sessions/current/continuation", "POST",
            new JSONObject().put("content-type", "application/json").put("x-csrf-token", csrf), "{}"));
        vault.write(active);
        if (session == null) { vault.clearPersonalContinuation(); result.put("unavailable",true); return result; }
        result.put("session", session); return result;
    }); }
    @PluginMethod public void prepareAgencyHandoff(PluginCall call) { execute(call, () -> {
        if (!connectionContext.equals(call.getString("connectionContext"))) throw new IllegalStateException("Installation changed");
        if (active == null || pendingEnrollment != null || replacing || handoffInterrupted()) throw new IllegalStateException("Connection unavailable");
        allowed(active);
        final TrustedConnection source = active;
        JSONObject prepared = NativeAgencyHandoff.prepare(source, call.getString("organizationId", ""), call.getString("csrfToken"),
            (connection, path, headers, body) -> connection == source ? managedRequest(connection, path, "POST", headers, body.toString()) : candidateRequest(connection, path, "POST", headers, body.toString()), this::compatibleCandidate);
        JSObject result = new JSObject(); result.put("crossHost", prepared != null);
        if (prepared != null) {
            prepared.put("context", connectionContext).put("policy", policy().context());
            vault.stageHandoff(active, prepared); pendingHandoff = prepared;
        } else { vault.stageHandoff(active, null); pendingHandoff = null; }
        return result;
    }); }
    private JSObject completedHandoff(TrustedConnection connection, JSONObject session) throws Exception {
        connection = connection.personalOnly();
        JSONObject completed = NativeAgencyHandoff.completed(connection, session);
        vault.stageHandoffSession(connection, completed, session); active = connection; pendingHandoff = completed;
        connectionContext = java.util.UUID.randomUUID().toString();
        JSObject result = connectionState(); result.put("session", session);
        notifyListeners("configurationChanged", connectionState()); return result;
    }
    @PluginMethod public void resumeAgencyHandoff(PluginCall call) { execute(call, () -> {
        if (!connectionContext.equals(call.getString("connectionContext")) || active == null || !handoffCanResume()) throw new IllegalStateException("Agency completion unavailable");
        final JSONObject pending = pendingHandoff;
        final boolean completed = pending.getString("phase").equals("completed");
        final TrustedConnection destination = NativeAgencyHandoff.resumeDestination(pending, active);
        compatibleApi(destination, destination != active);
        String csrf = completed ? pending.getJSONObject("publicSession").getString("csrfToken") : pending.getString("replacementCsrf");
        var headers = new JSONObject().put("content-type", "application/json").put("x-csrf-token", csrf);
        var response = destination == active ? managedRequest(destination, "/api/sessions/agency-handoff/current", "POST", headers, "{}") : candidateRequest(destination, "/api/sessions/agency-handoff/current", "POST", headers, "{}");
        if (response.status() == 401 || response.status() == 403) {
            vault.promoteHandoff(active); pendingHandoff = null; return connectionState();
        }
        if (response.status() != 200) throw new IllegalStateException("Agency session status unavailable");
        JSONObject session = new JSONObject(response.body());
        if (completed) session = NativeAgencyHandoff.recovered(pending, destination, session);
        else {
            if (!session.getJSONObject("organization").getString("id").equals(pending.getString("organizationId"))) throw new IllegalStateException("Agency completion changed");
            session.put("csrfToken", csrf);
        }
        return completedHandoff(destination, session);
    }); }
    @PluginMethod public void acknowledgeAgencyHandoff(PluginCall call) { execute(call, () -> {
        if (!connectionContext.equals(call.getString("connectionContext")) || pendingHandoff == null ||
            !pendingHandoff.optString("phase").equals("completed")) throw new IllegalStateException("Agency completion changed");
        allowed(active);
        if (!NativeAgencyHandoff.sessionIdentity(active).equals(pendingHandoff.getString("session"))) throw new IllegalStateException("Agency session changed");
        vault.promoteHandoff(active); pendingHandoff = null;
        return connectionState();
    }); }
    @PluginMethod public void confirmAgencyHandoff(PluginCall call) { execute(call, () -> {
        if (!connectionContext.equals(call.getString("connectionContext"))) throw new IllegalStateException("Installation changed");
        if (active == null || pendingEnrollment != null || replacing || pendingHandoff == null ||
            !connectionContext.equals(pendingHandoff.optString("context")) || !java.util.Objects.equals(policy().context(), pendingHandoff.optString("policy", null))) throw new IllegalStateException("Agency context changed");
        allowed(active);
        final TrustedConnection source = active;
        connectionContext = java.util.UUID.randomUUID().toString(); vault.pendingAuthentication(null);
        var transferred = NativeAgencyHandoff.finish(pendingHandoff, source,
            (connection, path, headers, body) -> connection == source ? managedRequest(connection, path, "POST", headers, body.toString()) : candidateRequest(connection, path, "POST", headers, body.toString()),
            this::compatibleCandidate, pending -> { vault.stageHandoff(active, pending); pendingHandoff = pending; });
        allowedCandidate(transferred.connection());
        return completedHandoff(transferred.connection(), transferred.session());
    }); }
    @PluginMethod public void switchAgency(PluginCall call) { execute(call, () -> {
        if (!connectionContext.equals(call.getString("connectionContext"))) throw new IllegalStateException("Installation changed");
        if (active == null || pendingEnrollment != null || replacing || handoffInterrupted()) throw new IllegalStateException("Connection unavailable");
        compatibleApi(active, false);
        String replacementCsrf = NativeAgencyHandoff.secret();
        pendingHandoff = new JSONObject().put("phase", "rotating").put("organizationId", call.getString("organizationId", ""))
            .put("session", NativeAgencyHandoff.sessionIdentity(active)).put("csrf", call.getString("csrfToken", "")).put("replacementCsrf", replacementCsrf);
        vault.stageHandoff(active, pendingHandoff);
        TrustedConnection.Reply reply;
        try {
            reply = managedRequest(active, "/api/sessions/agency-handoff/switch", "POST", new JSONObject().put("content-type", "application/json").put("x-agency-handoff", "1").put("x-csrf-token", call.getString("csrfToken", "")), new JSONObject().put("organizationId", call.getString("organizationId", "")).put("replacementCsrf", replacementCsrf).toString());
        } finally { vault.stageHandoff(active, pendingHandoff); }
        if (reply.status() != 200 && reply.status() != 201) {
            vault.promoteHandoff(active); pendingHandoff = null; throw new IllegalStateException("Agency switch denied");
        }
        vault.pendingAuthentication(null);
        return completedHandoff(active, new JSONObject(reply.body()));
    }); }
    @PluginMethod public void cancelAgencyHandoff(PluginCall call) { execute(call, () -> {
        if (!connectionContext.equals(call.getString("connectionContext"))) throw new IllegalStateException("Installation changed");
        if (pendingHandoff == null) return connectionState();
        if (handoffCanResume()) throw new IllegalStateException("Complete the validated agency switch");
        JSONObject restored = null;
        if (active != null) {
            var reply = managedRequest(active, "/api/sessions/current", "GET", new JSONObject(), null);
            if (reply.status() == 200 && NativeAgencyHandoff.sessionIdentity(active).equals(pendingHandoff.getString("session"))) {
                restored = new JSONObject(reply.body()).put("csrfToken", pendingHandoff.getString("csrf"));
            } else if (reply.status() != 401 && reply.status() != 403) throw new IllegalStateException("Original session status unavailable");
        }
        vault.pendingAuthentication(null);
        if (restored != null) return completedHandoff(active, restored);
        vault.promoteHandoff(active); pendingHandoff = null;
        connectionContext = java.util.UUID.randomUUID().toString(); return connectionState();
    }); }
    @PluginMethod public void beginAuthentication(PluginCall call) { execute(call, () -> {
        if (active == null || pendingEnrollment != null || replacing || handoffInterrupted()) throw new IllegalStateException("Pairing required");
        allowed(active);
        String purpose = call.getString("purpose", "");
        if (!purpose.equals("login") && !purpose.equals("switch")) throw new IllegalArgumentException("Invalid login purpose");
        vault.clearPersonalContinuation();
        compatibleApi(active, false);
        String installation = NativeAuthentication.installationIdentity(active.saved(), System.currentTimeMillis());
        vault.stageHandoff(active, null); pendingHandoff = null;
        // Discard an older native return before beginning a new explicit login.
        vault.pendingAuthentication(null);
        JSONObject headers = new JSONObject().put("content-type", "application/json").put("x-personal-authentication", "1");
        String csrf = call.getString("csrfToken"); if (csrf != null) headers.put("x-csrf-token", csrf);
        var reply = managedRequest(active, "/api/sessions/oidc/native/login", "POST", headers, new JSONObject().put("purpose", purpose).put("returnScheme", getContext().getPackageName() + ".auth").toString());
        vault.write(active); // Persist outgoing session revocation even if provider preparation fails.
        if (reply.status() != 200) throw new IllegalStateException("Sign-in unavailable");
        JSONObject body = new JSONObject(reply.body());
        String secret = body.getString("nativeSecret"), destination = body.getString("authorizationUrl");
        NativeAuthentication.validateStart(active.origin, destination, secret);
        allowed(active);
        long revision = revisions.current();
        JSONObject pending = new JSONObject().put("secret", secret).put("origin", active.origin)
            .put("trust", NativeAuthentication.connectionIdentity(active.origin, active.caPem)).put("context", policy().context())
            .put("installation", installation);
        String authenticationGeneration = call.getString("authenticationGeneration");
        if (NativeAuthentication.validTransitionGeneration(authenticationGeneration)) pending.put("authenticationGeneration", authenticationGeneration);
        vault.pendingAuthentication(pending);
        // The external browser owns provider pages; none inherits the Capacitor bridge.
        var launched = new java.util.concurrent.CountDownLatch(1);
        var failure = new java.util.concurrent.atomic.AtomicReference<Exception>();
        withReplyRealm(call, () -> {
            try {
                allowed(active);
                if (destroyed || revision != revisions.current()) throw new IllegalStateException("Policy changed");
                Intent intent = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(destination));
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                getActivity().startActivity(intent);
            } catch (Exception error) { failure.set(error); }
            finally { launched.countDown(); }
        });
        if (!launched.await(10, java.util.concurrent.TimeUnit.SECONDS) || failure.get() != null) {
            vault.pendingAuthentication(null); throw new IllegalStateException("Browser unavailable");
        }
        return new JSObject();
    }); }
    @PluginMethod public void finishAuthentication(PluginCall call) { execute(call, () -> {
        JSObject result = new JSObject(); result.put("outcome", "idle");
        // Preview cancellation preserves the original return; confirmed replacement
        // cannot send or redeem authentication traffic under outgoing authority.
        if (pendingEnrollment != null || replacing || pendingHandoff != null) return result;
        JSONObject pending = vault.pendingAuthentication();
        if (pending == null) return result;
        String installation = null;
        if (active != null) {
            try { installation = NativeAuthentication.installationIdentity(active.saved(), System.currentTimeMillis()); }
            catch (IllegalStateException expiredInstallation) { /* Old returns cannot revive an expired enrollment. */ }
        }
        if (active == null || !NativeAuthentication.contextMatches(pending, active.origin, active.caPem, policy().context(), installation)) {
            vault.pendingAuthentication(null); return result;
        }
        compatibleApi(active, false);
        var reply = managedRequest(active, "/api/sessions/oidc/native/finish", "POST", new JSONObject().put("content-type", "application/json").put("x-personal-authentication", "1"),
            new JSONObject().put("secret", pending.getString("secret")).toString());
        if (reply.status() != 200) {
            if (reply.status() == 401 || reply.status() == 403) { vault.pendingAuthentication(null); result.put("outcome", "failed"); return result; }
            throw new IllegalStateException("Sign-in return unavailable");
        }
        JSONObject body = new JSONObject(reply.body());
        var outcome = NativeAuthentication.finishOutcome(body);
        switch (outcome) {
            case SUCCEEDED -> vault.savePersonalContinuation(active, body.getJSONObject("session"));
            case WAITING, FAILED, PENDING, DENIED -> vault.write(active);
        }
        if (outcome != NativeAuthentication.Outcome.WAITING) vault.pendingAuthentication(null);
        result.put("outcome", outcome.name().toLowerCase(java.util.Locale.ROOT)); return result;
    }); }
    @Override protected void handleOnDestroy() {
        closeReplies();
        destroyed = true;
        NativePdfSessions.closeOwner(this);
        if (restrictionReceiver != null) getContext().unregisterReceiver(restrictionReceiver);
        policyObserver.shutdownNow(); executor.shutdownNow(); super.handleOnDestroy();
    }
}
