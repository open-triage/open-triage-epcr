package org.opentriage.development;

import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import java.util.function.Consumer;
import static org.junit.Assert.assertTrue;

/** Check the actual bridge on every instrumentation journey, including reloads. */
final class AndroidWebView {
    private AndroidWebView() {}

    static void onView(ActivityScenario<MainActivity> activity, Consumer<WebView> action) {
        activity.onActivity(screen -> {
            var view = screen.getBridge().getWebView();
            assertTrue("The bridge must already block content and file access", WebViewPolicy.enforce(view));
            action.accept(view);
        });
    }
}
