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

public final class CompanionActivity extends Activity {
    private static final int PORT = 47831;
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
        retry.setOnClickListener(view -> openServer());
        bar.addView(retry);
        Button change = new Button(this);
        change.setText("Change PC");
        change.setOnClickListener(view -> chooseServer());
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
                    status.setText("PC unavailable. Check Wi-Fi and open CineVault on your PC.");
                    retry.setVisibility(View.VISIBLE);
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
        if (server == null) chooseServer();
        else openServer();
    }

    private boolean sameServer(Uri url) {
        String origin = server;
        return origin != null && origin.equals(url.getScheme() + "://" + url.getEncodedAuthority());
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
                server = serverOrigin(field.getText().toString().trim());
                getPreferences(MODE_PRIVATE).edit().putString("server", server).apply();
                prompt.dismiss();
                openServer();
            } catch (IllegalArgumentException error) {
                field.setError("Enter a local address such as 192.168.1.20");
            }
        }));
        prompt.show();
    }

    private static String serverOrigin(String address) {
        URI uri = URI.create(address.contains("://") ? address : "http://" + address);
        String host = uri.getHost();
        int port = uri.getPort() < 0 ? PORT : uri.getPort();
        if (!"http".equals(uri.getScheme()) || host == null || uri.getUserInfo() != null ||
            port != PORT || uri.getQuery() != null || uri.getFragment() != null ||
            (!uri.getPath().isEmpty() && !"/".equals(uri.getPath()) && !"/tv".equals(uri.getPath())) ||
            !host.matches("(?:10\\.|192\\.168\\.|172\\.(?:1[6-9]|2[0-9]|3[01])\\.|169\\.254\\.)[0-9.]+")) {
            throw new IllegalArgumentException("Expected a private IPv4 address");
        }
        return "http://" + host + ":" + port;
    }

    private void openServer() {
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
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }
}
