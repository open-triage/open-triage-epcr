package org.opentriage.development;

import android.webkit.WebView;

/** The Capacitor shell serves bundled resources over its local HTTPS origin.
 * It never needs direct access to files or Android content providers. */
final class WebViewPolicy {
    private WebViewPolicy() {}

    /** Restrict the view on the UI thread. Return false if the caller encountered
     * an unrestricted view, so a pending operation can be rejected. */
    static boolean enforce(WebView view) {
        var settings = view.getSettings();
        if (!settings.getAllowContentAccess() && !settings.getAllowFileAccess()) return true;
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        return false;
    }
}
