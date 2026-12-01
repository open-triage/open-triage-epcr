package org.opentriage.development;

import android.content.Context;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.util.Map;

/** Keeps the local WebView origin and browser service worker while fetching public UI from the paired server. */
final class NativeUiServer {
    private final Context context;
    private final ConnectionVault vault;
    NativeUiServer(Context context) {
        this.context = context.getApplicationContext();
        this.vault = new ConnectionVault(this.context);
    }
    WebResourceResponse intercept(WebResourceRequest request, boolean worker) {
        String path = NativeUiRequest.path(request.getUrl().toString(), request.getMethod());
        if (path == null) return null;
        // Capacitor injects the native bridge at document start, including documents from CacheStorage.
        if (!androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.DOCUMENT_START_SCRIPT)) return null;
        try {
            var retained = vault.publicUiConnection();
            if (retained == null || new ManagedConfiguration(context).refresh().forConnection(retained).blocked()) return unavailable(worker || path.startsWith("/_next/static/"));
            // Public transport never forwards vault cookies or WebView request headers.
            var response = retained.publicUi(path);
            var current = vault.publicUiConnection();
            if (current == null || !current.origin.equals(retained.origin) || !current.caPem.equals(retained.caPem) ||
                new ManagedConfiguration(context).refresh().forConnection(current).blocked()) return unavailable(worker || path.startsWith("/_next/static/"));
            String contentType = response.headers().getString("content-type");
            return new WebResourceResponse(contentType.split(";", 2)[0], "UTF-8", 200, "OK",
                Map.of("Cache-Control", "no-cache", "X-Content-Type-Options", "nosniff"), new ByteArrayInputStream(response.bytes()));
        } catch (Exception unavailable) { return unavailable(worker || path.startsWith("/_next/static/")); }
    }
    private static WebResourceResponse unavailable(boolean worker) {
        // Worker and hosted-chunk requests must fail so cached assets remain eligible;
        // only local documents may fall back to the APK loading screen.
        return !worker ? null : new WebResourceResponse("text/plain", "UTF-8", 503, "UI unavailable",
            Map.of("Cache-Control", "no-store"), new ByteArrayInputStream(new byte[0]));
    }
}
