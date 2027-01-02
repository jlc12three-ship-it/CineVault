package local.cinevault.companion;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class CompanionActivity extends Activity {
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Runnable reconnect = () -> findPcs(true);
    private int retryDelay = 4000;
    private boolean waitingForPc;
    private boolean foreground;
    private int connectionRequest;
    private String serverId;
    private WebView library;
    private String server;
    private TextView status;
    private Button retry;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private WebChromeClient chrome;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);

        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        status = new TextView(this);
        status.setPadding(20, 0, 8, 0);
        status.setText("CineVault");
        bar.addView(status, new LinearLayout.LayoutParams(0, -2, 1));
        retry = new Button(this);
        retry.setText("Retry");
        retry.setVisibility(View.GONE);
        retry.setOnClickListener(view -> findPcs(true));
        bar.addView(retry);
        Button change = new Button(this);
        change.setText("Change PC");
        change.setOnClickListener(view -> findPcs(false));
        bar.addView(change);
        layout.addView(bar);

        library = new WebView(this);
        library.getSettings().setJavaScriptEnabled(true);
        library.getSettings().setDomStorageEnabled(true);
        library.getSettings().setAllowFileAccess(false);
        library.getSettings().setAllowContentAccess(false);
        library.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !sameServer(request.getUrl());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (sameServer(url) || ("https".equals(url.getScheme()) && "image.tmdb.org".equals(url.getHost()))) {
                    return null;
                }
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked",
                    java.util.Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    waitForPc();
                }
            }
        });
        chrome = new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                fullscreen = view;
                fullscreenCallback = callback;
                setContentView(view);
            }

            @Override
            public void onHideCustomView() {
                if (fullscreen == null) return;
                fullscreen = null;
                setContentView(layout);
                fullscreenCallback.onCustomViewHidden();
                fullscreenCallback = null;
            }
        };
        library.setWebChromeClient(chrome);
        layout.addView(library, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(layout);

        server = getPreferences(MODE_PRIVATE).getString("server", null);
        serverId = getPreferences(MODE_PRIVATE).getString("server-id", null);
        if (server != null && serverId == null) {
            // Preserve the address saved by older CineVault versions.
            openServer();
        } else {
            findPcs(true);
        }
    }

    private boolean sameServer(Uri url) {
        String origin = server;
        return origin != null && origin.equals(url.getScheme() + "://" + url.getEncodedAuthority());
    }

    private void findPcs(boolean reconnect) {
        library.removeCallbacks(this.reconnect);
        waitingForPc = false;
        int request = ++connectionRequest;
        String savedOrigin = server;
        String savedId = serverId;
        status.setText("Finding CineVault PCs…");
        retry.setVisibility(View.GONE);
        network.execute(() -> {
            TvDiscovery.Pc direct = reconnect && savedOrigin != null && savedId != null
                ? TvDiscovery.verify(savedOrigin, savedId) : null;
            if (direct != null) {
                runOnUiThread(() -> { if (isCurrent(request)) connect(direct); });
                return;
            }
            List<TvDiscovery.Pc> matches = new ArrayList<>();
            try { matches = TvDiscovery.find(); } catch (java.io.IOException unavailable) { /* Show retry. */ }
            final List<TvDiscovery.Pc> results = matches;
            runOnUiThread(() -> {
                if (!isCurrent(request)) return;
                if (reconnect && savedId != null) {
                    for (TvDiscovery.Pc pc : results) {
                        if (savedId.equals(pc.id)) {
                            verifyAndConnect(pc);
                            return;
                        }
                    }
                    waitForPc();
                    return;
                }
                choosePc(results);
            });
        });
    }

    private boolean isCurrent(int request) {
        return request == connectionRequest && !isFinishing() && !isDestroyed();
    }

    private void choosePc(List<TvDiscovery.Pc> results) {
        status.setText(results.isEmpty() ? "CineVault PC unavailable" : "Choose your PC");
        retry.setVisibility(View.VISIBLE);
        AlertDialog.Builder prompt = new AlertDialog.Builder(this)
            .setTitle(results.isEmpty() ? "No CineVault PCs found" : "Choose your CineVault PC")
            .setNegativeButton("Cancel", null)
            .setNeutralButton("Enter address", (dialog, button) -> chooseServer());
        if (results.isEmpty()) {
            prompt.setMessage("Check that CineVault is running and both devices are on the same home network.")
                .setPositiveButton("Try again", (dialog, button) -> findPcs(true));
        } else {
            String[] names = new String[results.size()];
            for (int i = 0; i < results.size(); i++) names[i] = results.get(i).name;
            prompt.setItems(names, (dialog, index) -> verifyAndConnect(results.get(index)));
        }
        prompt.show();
    }

    private void verifyAndConnect(TvDiscovery.Pc pc) {
        int request = ++connectionRequest;
        status.setText("Connecting to " + pc.name + "…");
        network.execute(() -> {
            TvDiscovery.Pc verified = TvDiscovery.verify(pc.origin, pc.id);
            runOnUiThread(() -> {
                if (!isCurrent(request)) return;
                if (verified != null) connect(verified);
                else {
                    if (pc.id.equals(serverId)) waitForPc();
                    else {
                        status.setText("PC unavailable. Check the connection and try again.");
                        retry.setVisibility(View.VISIBLE);
                    }
                }
            });
        });
    }

    private void connect(TvDiscovery.Pc pc) {
        saveServer(pc.origin, pc.id);
        openServer();
    }

    private void saveServer(String origin, String id) {
        server = origin;
        serverId = id;
        getPreferences(MODE_PRIVATE).edit().putString("server", origin).putString("server-id", id).apply();
    }

    private void chooseServer() {
        EditText field = new EditText(this);
        field.setSingleLine();
        field.setHint("192.168.1.20");
        if (server != null) field.setText(Uri.parse(server).getHost());
        AlertDialog prompt = new AlertDialog.Builder(this)
            .setTitle("Connect to your PC")
            .setMessage("Enter the address shown under Phone & TV streaming in CineVault desktop Settings.")
            .setView(field)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Connect", null)
            .create();
        prompt.setOnShowListener(ignored -> prompt.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            try {
                String origin = serverOrigin(field.getText().toString().trim());
                prompt.dismiss();
                int request = ++connectionRequest;
                network.execute(() -> {
                    TvDiscovery.Pc verified = TvDiscovery.verify(origin, null);
                    runOnUiThread(() -> {
                        if (!isCurrent(request)) return;
                        saveServer(origin, verified == null ? null : verified.id);
                        openServer();
                    });
                });
            } catch (IllegalArgumentException error) {
                field.setError("Enter a local address such as 192.168.1.20");
            }
        }));
        prompt.show();
    }

    private static String serverOrigin(String address) {
        URI uri = URI.create(address.contains("://") ? address : "http://" + address);
        String host = uri.getHost();
        int port = uri.getPort() < 0 ? TvDiscovery.PORT : uri.getPort();
        if (!"http".equals(uri.getScheme()) || host == null || uri.getUserInfo() != null ||
            port != TvDiscovery.PORT || uri.getQuery() != null || uri.getFragment() != null ||
            (!uri.getPath().isEmpty() && !"/".equals(uri.getPath()) && !"/tv".equals(uri.getPath())) ||
            !TvDiscovery.privateAddress(host)) {
            throw new IllegalArgumentException("Expected a private IPv4 address");
        }
        return "http://" + host + ":" + port;
    }

    private void openServer() {
        waitingForPc = false;
        library.removeCallbacks(reconnect);
        retryDelay = 4000;
        status.setText("CineVault");
        retry.setVisibility(View.GONE);
        boolean tv = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_TYPE_MASK) == Configuration.UI_MODE_TYPE_TELEVISION
            || getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
        library.loadUrl(server + (tv ? "/tv" : "/"));
        library.requestFocus();
    }

    @Override
    public void onBackPressed() {
        if (fullscreen != null) chrome.onHideCustomView();
        else library.evaluateJavascript(
            "(() => { const key = location.pathname === '/tv' ? 'BrowserBack' : 'Escape'; " +
            "return !(document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', " +
            "{key, bubbles: true, cancelable: true})); })()",
            handled -> { if (!"true".equals(handled)) finish(); });
    }

    @Override
    protected void onDestroy() {
        connectionRequest++;
        library.removeCallbacks(reconnect);
        network.shutdownNow();
        super.onDestroy();
    }

    @Override
    protected void onPause() {
        foreground = false;
        library.removeCallbacks(reconnect);
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        if (waitingForPc) library.post(reconnect);
    }

    private void waitForPc() {
        retry.setVisibility(View.VISIBLE);
        if (serverId == null) {
            status.setText("CineVault PC unavailable. Retry or change PC.");
            return;
        }
        waitingForPc = true;
        status.setText("Waiting for your CineVault PC to return…");
        library.removeCallbacks(reconnect);
        if (foreground) {
            library.postDelayed(reconnect, retryDelay);
            retryDelay = Math.min(15000, retryDelay * 2);
        }
    }
}
