package com.cinderbyte.kokugo;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.zip.GZIPInputStream;

/**
 * 国語辞典 — offline Japanese-Japanese dictionary.
 * The UI lives in assets/www; this activity hosts it and gives it
 * read-only access to the bundled SQLite dictionary.
 */
public class MainActivity extends Activity {

    /** Bump when assets/kokugo.db.gz changes so the new data is unpacked. */
    private static final String DB_VERSION = "1";
    private static final String DB_ASSET = "kokugo.db.gz";
    private static final String DB_PLAIN = "kokugo.db";

    private static final Object LOCK = new Object();
    private static volatile SQLiteDatabase db;
    private static volatile String status = "copying|0";

    private WebView web;
    private SharedPreferences prefs;
    private volatile String pendingQuery = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("kokugo", Context.MODE_PRIVATE);
        pendingQuery = textFromIntent(getIntent());

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#f4efe4"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setTextZoom(100);
        s.setSupportZoom(false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u.toString().startsWith("file:///android_asset/")) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) {
                }
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "Native");
        web.loadUrl("file:///android_asset/www/index.html");

        if (db == null) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    openDatabase();
                }
            }).start();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String t = textFromIntent(intent);
        if (t != null) {
            pendingQuery = t;
            web.evaluateJavascript("window.kokugoExternal && window.kokugoExternal()", null);
        }
    }

    private static String textFromIntent(Intent intent) {
        if (intent == null) return null;
        CharSequence cs = null;
        if (Build.VERSION.SDK_INT >= 23 && Intent.ACTION_PROCESS_TEXT.equals(intent.getAction())) {
            cs = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT);
        } else if (Intent.ACTION_SEND.equals(intent.getAction())) {
            cs = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        }
        if (cs == null) return null;
        String t = cs.toString().trim();
        return t.isEmpty() ? null : t;
    }

    private void openDatabase() {
        synchronized (LOCK) {
            if (db != null) {
                status = "ready|100";
                return;
            }
            try {
                File f = new File(getFilesDir(), "kokugo.db");
                if (!f.exists() || !DB_VERSION.equals(prefs.getString("dbv", ""))) {
                    unpack(f);
                    prefs.edit().putString("dbv", DB_VERSION).apply();
                }
                db = SQLiteDatabase.openDatabase(f.getPath(), null,
                        SQLiteDatabase.OPEN_READONLY | SQLiteDatabase.NO_LOCALIZED_COLLATORS);
                status = "ready|100";
            } catch (Throwable t) {
                status = "error|" + t.getClass().getSimpleName() + ": " + t.getMessage();
            }
        }
    }

    private void unpack(File dest) throws Exception {
        long total = 1;
        try (InputStream in = getAssets().open("kokugo.db.size")) {
            byte[] b = new byte[32];
            int n = in.read(b);
            total = Long.parseLong(new String(b, 0, Math.max(n, 0), "UTF-8").trim());
        } catch (Exception ignored) {
        }
        File tmp = new File(dest.getPath() + ".tmp");
        long done = 0;
        try (InputStream in = openDbAsset();
             OutputStream out = new FileOutputStream(tmp)) {
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                done += n;
                status = "copying|" + Math.min(99, (int) (done * 100 / total));
            }
        }
        if (dest.exists() && !dest.delete()) throw new Exception("cannot replace old dictionary");
        if (!tmp.renameTo(dest)) throw new Exception("cannot move dictionary into place");
    }

    /**
     * The Android build unpacks .gz assets, so the APK normally holds the plain
     * kokugo.db (stored zip-compressed). Fall back to the .gz name just in case.
     */
    private InputStream openDbAsset() throws java.io.IOException {
        try {
            return getAssets().open(DB_PLAIN);
        } catch (java.io.FileNotFoundException e) {
            return new GZIPInputStream(getAssets().open(DB_ASSET), 1 << 16);
        }
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.kokugoBack && window.kokugoBack()) ? 'y' : 'n'", value -> {
            if (value == null || !value.contains("y")) finish();
        });
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        web.evaluateJavascript("window.kokugoTheme && window.kokugoTheme()", null);
    }

    /** Methods callable from JavaScript as window.Native.* */
    private class Bridge {

        @JavascriptInterface
        public String status() {
            return status;
        }

        @JavascriptInterface
        public String query(String sql, String argsJson) {
            SQLiteDatabase d = db;
            if (d == null) return "[]";
            Cursor c = null;
            try {
                JSONArray a = new JSONArray(argsJson == null ? "[]" : argsJson);
                String[] args = new String[a.length()];
                for (int i = 0; i < args.length; i++) args[i] = a.getString(i);
                c = d.rawQuery(sql, args);
                JSONArray rows = new JSONArray();
                int cols = c.getColumnCount();
                while (c.moveToNext()) {
                    JSONArray row = new JSONArray();
                    for (int i = 0; i < cols; i++) {
                        switch (c.getType(i)) {
                            case Cursor.FIELD_TYPE_NULL:
                                row.put(JSONObject.NULL);
                                break;
                            case Cursor.FIELD_TYPE_INTEGER:
                                row.put(c.getLong(i));
                                break;
                            case Cursor.FIELD_TYPE_FLOAT:
                                row.put(c.getDouble(i));
                                break;
                            default:
                                row.put(c.getString(i));
                        }
                    }
                    rows.put(row);
                }
                return rows.toString();
            } catch (Exception e) {
                try {
                    return new JSONObject().put("error", String.valueOf(e.getMessage())).toString();
                } catch (Exception e2) {
                    return "{\"error\":\"query failed\"}";
                }
            } finally {
                if (c != null) c.close();
            }
        }

        @JavascriptInterface
        public String getPref(String key) {
            return prefs.getString("p_" + key, null);
        }

        @JavascriptInterface
        public void setPref(String key, String value) {
            prefs.edit().putString("p_" + key, value).apply();
        }

        @JavascriptInterface
        public boolean isNight() {
            int m = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
            return m == Configuration.UI_MODE_NIGHT_YES;
        }

        @JavascriptInterface
        public String takePendingQuery() {
            String q = pendingQuery;
            pendingQuery = null;
            return q == null ? "" : q;
        }

        @JavascriptInterface
        public void share(final String title, final String text) {
            runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, title);
                send.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(send, title));
            });
        }

        @JavascriptInterface
        public void copy(String text) {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("kokugo", text));
        }

        @JavascriptInterface
        public void setBars(final String statusColor, final String navColor, final boolean light) {
            runOnUiThread(() -> {
                try {
                    Window w = getWindow();
                    w.setStatusBarColor(Color.parseColor(statusColor));
                    w.setNavigationBarColor(Color.parseColor(navColor));
                    web.setBackgroundColor(Color.parseColor(statusColor));
                    int flags = w.getDecorView().getSystemUiVisibility();
                    if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    else flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (Build.VERSION.SDK_INT >= 26) {
                        if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                        else flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    }
                    w.getDecorView().setSystemUiVisibility(flags);
                } catch (Exception ignored) {
                }
            });
        }
    }
}
