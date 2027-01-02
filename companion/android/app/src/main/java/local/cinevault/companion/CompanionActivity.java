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
    private final Runnable checkConnection = this::checkConnectedPc;
    private boolean television;
    private boolean pageOpen;
    private boolean pageFailed;
    private int missedChecks;
    private String pairingSecret;
    private int retryDelay = 4000;
    private boolean waitingForPc;
    private boolean foreground;
    private int connectionRequest;
    private String serverId;
    private WebView library;
    private volatile String server;
    private TextView status;
    private Button retry;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private WebChromeClient chrome;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        television = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_TYPE_MASK) == Configuration.UI_MODE_TYPE_TELEVISION
            || getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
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
                if (request.isForMainFrame() && sameServer(request.getUrl())) {
                    pageFailed = true;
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
        pairingSecret = getPreferences(MODE_PRIVATE).getString("tv-pairing", null);
        if (server != null && serverId == null) {
            // Preserve the address saved by older CineVault versions.
            openServer(null, null);
        } else {
            findPcs(true);
        }
    }

    private boolean sameServer(Uri url) {
        String origin = server;
        return origin != null && origin.equals(url.getScheme() + "://" + url.getEncodedAuthority());
    }

    private void findPcs(boolean reconnecting) {
        library.removeCallbacks(reconnect);
        library.removeCallbacks(checkConnection);
        waitingForPc = false;
        int request = ++connectionRequest;
        String savedOrigin = server;
        String savedId = serverId;
        String savedSecret = pairingSecret;
        String browserSession = television && reconnecting && savedOrigin != null ? rememberedCookie(savedOrigin) : null;
        status.setText("Finding CineVault PCs…");
        retry.setVisibility(View.GONE);
        network.execute(() -> {
            if (reconnecting && savedOrigin != null && savedId != null) {
                TvDiscovery.Pc direct = TvDiscovery.verify(savedOrigin, savedId);
                if (direct != null) {
                    String ticket = television ? reconnectTicket(direct, savedSecret, browserSession) : null;
                    if (!television || ticket != null || (savedSecret == null && browserSession == null)) {
                        runOnUiThread(() -> {
                            if (isCurrent(request)) openRemembered(direct, ticket);
                        });
                        return;
                    }
                }
            }
            List<TvDiscovery.Pc> matches = new ArrayList<>();
            try { matches = TvDiscovery.find(); } catch (java.io.IOException unavailable) { /* Show retry. */ }
            if (reconnecting && savedId != null) {
                for (TvDiscovery.Pc pc : matches) {
                    if (!savedId.equals(pc.id)) continue;
                    if (television) {
                        String ticket = reconnectTicket(pc, savedSecret, browserSession);
                        if (ticket != null) {
                            runOnUiThread(() -> { if (isCurrent(request)) openRemembered(pc, ticket); });
                            return;
                        }
                    } else {
                        TvDiscovery.Pc verified = TvDiscovery.verify(pc.origin, savedId);
                        if (verified != null) {
                            runOnUiThread(() -> { if (isCurrent(request)) selectPc(verified); });
                            return;
                        }
                    }
                }
                runOnUiThread(() -> { if (isCurrent(request)) waitForPc(); });
                return;
            }
            final List<TvDiscovery.Pc> results = matches;
            runOnUiThread(() -> { if (isCurrent(request)) choosePc(results); });
        });
    }

    private static String rememberedCookie(String origin) {
        String cookies = CookieManager.getInstance().getCookie(origin);
        if (cookies == null) return null;
        for (String cookie : cookies.split(";\\s*")) {
            if (cookie.matches("cvMobile=[a-f0-9]{64}")) return cookie.substring("cvMobile=".length());
        }
        return null;
    }

    private static String reconnectTicket(TvDiscovery.Pc pc, String secret, String browserSession) {
        String ticket = TvDiscovery.ticket(pc.origin, pc.id, secret, false);
        return ticket != null ? ticket : TvDiscovery.ticket(pc.origin, pc.id, browserSession, true);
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
                if (verified != null) selectPc(verified);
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

    private void selectPc(TvDiscovery.Pc pc) {
        pairingSecret = television ? TvDiscovery.secret() : null;
        saveServer(pc.origin, pc.id);
        openServer(null, pairingSecret);
    }

    private void openRemembered(TvDiscovery.Pc pc, String ticket) {
        boolean continuing = pc.origin.equals(server) && pageOpen && !pageFailed;
        String enrollment = null;
        if (television && pairingSecret == null) {
            pairingSecret = TvDiscovery.secret();
            enrollment = pairingSecret;
        }
        saveServer(pc.origin, pc.id);
        if (continuing && enrollment == null) {
            waitingForPc = false;
            resetConnectionLabels();
        } else {
            openServer(ticket, enrollment);
        }
    }

    private void saveServer(String origin, String id) {
        server = origin;
        serverId = id;
        getPreferences(MODE_PRIVATE).edit().putString("server", origin).putString("server-id", id)
            .putString("tv-pairing", pairingSecret).apply();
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
                        if (verified != null) selectPc(verified);
                        else {
                            pairingSecret = null;
                            saveServer(origin, null);
                            openServer(null, null);
                        }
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

    private void openServer(String ticket, String enrollment) {
        waitingForPc = false;
        pageFailed = false;
        pageOpen = true;
        resetConnectionLabels();
        String fragment = ticket == null ? "" : "#tvTicket=" + ticket;
        if (enrollment != null) fragment += (fragment.isEmpty() ? "#" : "&") + "tvPair=" + enrollment;
        library.loadUrl(server + (television ? "/tv" : "/") + fragment);
        library.requestFocus();
    }

    private void resetConnectionLabels() {
        library.removeCallbacks(reconnect);
        retryDelay = 4000;
        missedChecks = 0;
        status.setText("CineVault");
        retry.setVisibility(View.GONE);
        scheduleConnectionCheck();
    }

    private void scheduleConnectionCheck() {
        library.removeCallbacks(checkConnection);
        if (foreground && television && pageOpen && serverId != null && !waitingForPc) {
            library.postDelayed(checkConnection, 8000);
        }
    }

    private void checkConnectedPc() {
        if (!foreground || server == null || waitingForPc) return;
        String origin = server;
        String id = serverId;
        int request = connectionRequest;
        network.execute(() -> {
            boolean connected = TvDiscovery.verify(origin, id) != null;
            runOnUiThread(() -> {
                if (!isCurrent(request) || !foreground || waitingForPc) return;
                if (connected) missedChecks = 0;
                else if (++missedChecks >= 2) {
                    findPcs(true);
                    return;
                }
                scheduleConnectionCheck();
            });
        });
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
        library.removeCallbacks(checkConnection);
        network.shutdownNow();
        super.onDestroy();
    }

    @Override
    protected void onPause() {
        foreground = false;
        library.removeCallbacks(reconnect);
        library.removeCallbacks(checkConnection);
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = true;
        if (waitingForPc) library.post(reconnect);
        else scheduleConnectionCheck();
    }

    private void waitForPc() {
        retry.setVisibility(View.VISIBLE);
        if (serverId == null) {
            status.setText("CineVault PC unavailable. Retry or change PC.");
            return;
        }
        waitingForPc = true;
        library.removeCallbacks(checkConnection);
        status.setText("Waiting for your CineVault PC to return…");
        library.removeCallbacks(reconnect);
        if (foreground) {
            library.postDelayed(reconnect, retryDelay);
            retryDelay = Math.min(15000, retryDelay * 2);
        }
    }
}
