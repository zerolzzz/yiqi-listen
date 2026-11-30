package com.yiqi.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.system.Os;
import android.util.Log;
import android.util.DisplayMetrics;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.ConsoleMessage;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.widget.Button;
import android.widget.TextView;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class MainActivity extends Activity {

    private static final String TAG = "YiqiTV";
    private static final int SERVER_PORT = 3000;
    private static final String SERVER_BASE = "http://127.0.0.1:" + SERVER_PORT + "/";
    private static final String ASSET_NODE_DIR = "node-project";
    private static final String DATA_DIR_NAME = "node-data";
    private static final String PREFS_NAME = "yiqi_tv_runtime";
    private static final String NODE_MARKER_KEY = "node_copy_marker";
    private static final long STARTUP_TIMEOUT_MS = 30_000;
    private static final int REQUEST_FILE_CHOOSER = 3001;

    private TvWebView webView;
    private View startupPanel;
    private TextView startupText;
    private Button retryButton;
    private Button exitButton;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private volatile boolean nodeStarted = false;
    private volatile boolean destroyed = false;
    private volatile String currentUrl = "";
    private volatile boolean webViewEditable = false;
    private ValueCallback<Uri[]> fileChooserCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(R.layout.activity_main);

        webView = findViewById(R.id.web_view);
        startupPanel = findViewById(R.id.startup_panel);
        startupText = findViewById(R.id.startup_text);
        retryButton = findViewById(R.id.retry_button);
        exitButton = findViewById(R.id.exit_button);

        configureWebView();
        retryButton.setOnClickListener(view -> retryStartup());
        exitButton.setOnClickListener(view -> confirmStartupExit());
        startHost();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUserAgentString(settings.getUserAgentString() + " YiqiTV/1.0");
        // 固定 1280 设计宽度，按实际屏幕逻辑宽度统一缩放，适配不同分辨率/密度的电视与投影仪
        try {
            DisplayMetrics metrics = getResources().getDisplayMetrics();
            int logicalWidth = Math.round(metrics.widthPixels / metrics.density);
            int initialScale = Math.round((logicalWidth / 1280f) * 100);
            initialScale = Math.max(40, Math.min(300, initialScale));
            webView.setInitialScale(initialScale);
        } catch (Exception ignored) { /* ignore */ }
        WebView.setWebContentsDebuggingEnabled(true);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(false);
        webView.setClickable(true);
        webView.setWebViewClient(new YiqiWebViewClient(this));
        webView.setWebChromeClient(new FileChooserWebChromeClient(this));
        webView.addJavascriptInterface(new TvBridge(this), "yiqiTv");
    }

    /** Maps a key code to a semantic TV action, or null when not handled. */
    static String keyActionFor(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return "right";
            case KeyEvent.KEYCODE_DPAD_UP:
                return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN:
                return "down";
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
                return "center";
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_ESCAPE:
                return "back";
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                return "playPause";
            case KeyEvent.KEYCODE_MEDIA_NEXT:
                return "skip";
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
                return "previous";
            default:
                return null;
        }
    }

    /**
     * Routes a TV key action into the web page. Called first from TvWebView so
     * the WebView never swallows remote keys, and as a fallback from the
     * activity when the WebView is not focused/visible.
     */
    boolean handleTvKey(final String action) {
        if (webView == null || webView.getVisibility() != View.VISIBLE) {
            return false;
        }
        // Let ENTER reach editable fields so typing still works on the TV.
        if ("center".equals(action) && webViewEditable) {
            return false;
        }
        final String script = "window.__yiqiTvAction && window.__yiqiTvAction('" + action + "');";
        try {
            if ("center".equals(action)) {
                webView.evaluateJavascript(script, result -> {
                    String value = result == null ? "" : result.trim().replace("\"", "");
                    Log.d(TAG, "evaluate center -> " + result + " value=" + value);
                    if ("pick".equals(value)) {
                        launchChooserIntent(null);
                    }
                });
            } else if ("back".equals(action)) {
                webView.evaluateJavascript(script, result -> {
                    String value = result == null ? "" : result.trim().replace("\"", "");
                    Log.d(TAG, "evaluate back -> " + result + " value=" + value);
                    if (!"handled".equals(value) && !"close".equals(value)) {
                        if (webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            requestExitFromWeb();
                        }
                    }
                });
            } else {
                webView.evaluateJavascript(script, result -> Log.d(TAG, "evaluate " + action + " -> " + result));
            }
        } catch (Exception error) {
            Log.e(TAG, "evaluate failed action=" + action, error);
        }
        return true;
    }

    private void exitApp() {
        if (destroyed) {
            return;
        }
        try {
            stopService(new Intent(this, YiqiHostService.class));
        } catch (Exception ignored) {
        }
        finishAndRemoveTask();
    }

    private void confirmStartupExit() {
        if (destroyed) return;
        new AlertDialog.Builder(this)
                .setTitle("退出一起听？")
                .setMessage("退出后电视端将停止播放，手机端也会断开连接。")
                .setPositiveButton("确定退出", (dialog, which) -> exitApp())
                .setNegativeButton("取消", null)
                .show();
    }

    private void requestExitFromWeb() {
        if (webView == null) return;
        try {
            webView.evaluateJavascript("window.__yiqiTvRequestExit && window.__yiqiTvRequestExit();", null);
        } catch (Exception ignored) { /* ignore */ }
    }

    private void startHost() {
        if (nodeStarted) {
            return;
        }
        nodeStarted = true;
        startupPanel.setVisibility(View.VISIBLE);
        retryButton.setVisibility(View.GONE);
        exitButton.setVisibility(View.VISIBLE);
        startupText.setText(getString(R.string.starting_host));
        startHostService();
        executor.execute(() -> {
            try {
                File dataDir = new File(getFilesDir(), DATA_DIR_NAME);
                if (!dataDir.exists() && !dataDir.mkdirs()) {
                    throw new IOException("无法创建数据目录");
                }
                try {
                    Os.setenv("TMPDIR", getCacheDir().getAbsolutePath(), true);
                } catch (Exception ignored) {
                }


                long deadline = System.currentTimeMillis() + STARTUP_TIMEOUT_MS;
                boolean ready = false;
                while (!destroyed && System.currentTimeMillis() < deadline) {
                    if (serverReady()) {
                        ready = true;
                        break;
                    }
                    Thread.sleep(300);
                }
                if (!ready) {
                    throw new IOException("播放主机启动超时");
                }
                String token = readHostToken(dataDir);
                if (token.isEmpty()) {
                    throw new IOException("播放主机令牌读取失败");
                }
                final String url = SERVER_BASE + "tv-host.html?host=" + token;
                currentUrl = url;
                mainHandler.post(() -> {
                    if (destroyed) {
                        return;
                    }
                    startupPanel.setVisibility(View.GONE);
                    webView.setVisibility(View.VISIBLE);
                    webView.requestFocus();
                    webView.loadUrl(url);
                });
            } catch (Exception error) {
                Log.e(TAG, "start host failed", error);
                nodeStarted = false;
                mainHandler.post(() -> {
                    if (destroyed) {
                        return;
                    }
                    startupText.setText(getString(R.string.start_failed, error.getMessage()));
                    retryButton.setVisibility(View.VISIBLE);
                    exitButton.setVisibility(View.VISIBLE);
                    retryButton.requestFocus();
                });
            }
        });
    }

    private void startHostService() {
        Intent intent = new Intent(this, YiqiHostService.class);
        if (Build.VERSION.SDK_INT >= 26) {
            startForegroundService(intent);
        } else {
            startService(intent);
        }
    }

    private void retryStartup() {
        // 重试统一走 startHost()：重新确认 Node 是否就绪并加载主页，
        // 而不是 webView.reload() 一个可能已失效的 URL（reload 死 URL 会反复失败、
        // WebView 抢焦点、back 键被吞 → 卡死退不掉）。
        // startHost() 内部有 nodeStarted 守卫，失败时已重置为 false，可安全重入；
        // Service 侧 nodeStarted 保持 true，不会重复启动 Node（避免 native 崩溃）。
        startHost();
    }

    private File prepareNodeProject() throws IOException {
        File dir = new File(getFilesDir(), ASSET_NODE_DIR);
        long marker = apkUpdateMarker();
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        boolean needsCopy = prefs.getLong(NODE_MARKER_KEY, 0) != marker
                || !new File(dir, "bootstrap.cjs").isFile();
        if (needsCopy) {
            deleteRecursively(dir);
            copyAssetFolder(ASSET_NODE_DIR, dir);
            prefs.edit().putLong(NODE_MARKER_KEY, marker).apply();
        }
        return dir;
    }

    private long apkUpdateMarker() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            return info.lastUpdateTime;
        } catch (PackageManager.NameNotFoundException error) {
            return 0;
        }
    }

    private boolean serverReady() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(SERVER_BASE + "api/state").openConnection();
            connection.setConnectTimeout(800);
            connection.setReadTimeout(800);
            connection.setRequestMethod("GET");
            return connection.getResponseCode() == 200;
        } catch (IOException error) {
            return false;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private String readHostToken(File dataDir) throws IOException {
        File file = new File(dataDir, "host-token.txt");
        StringBuilder builder = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                builder.append(line);
            }
        }
        return builder.toString().trim();
    }

    private void copyAssetFolder(String assetPath, File target) throws IOException {
        String[] children = getAssets().list(assetPath);
        if (children.length == 0) {
            copyAsset(assetPath, target);
            return;
        }
        if (!target.exists() && !target.mkdirs()) {
            throw new IOException("无法创建目录: " + target.getAbsolutePath());
        }
        for (String child : children) {
            copyAssetFolder(assetPath + "/" + child, new File(target, child));
        }
    }

    private void copyAsset(String assetPath, File target) throws IOException {
        InputStream input = getAssets().open(assetPath);
        try {
            File parent = target.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) {
                throw new IOException("无法创建目录: " + parent.getAbsolutePath());
            }
            FileOutputStream output = new FileOutputStream(target);
            try {
                byte[] buffer = new byte[8192];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                }
                output.flush();
            } finally {
                output.close();
            }
        } finally {
            input.close();
        }
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) {
            return;
        }
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        file.delete();
    }

    void onWebPageFinished() {
        mainHandler.post(() -> {
            if (destroyed || webView == null) {
                return;
            }
            webView.requestFocus();
        });
    }

    void onWebConnectionError() {
        mainHandler.post(() -> {
            if (destroyed) {
                return;
            }
            startupPanel.setVisibility(View.VISIBLE);
            startupText.setText(getString(R.string.load_failed));
            retryButton.setVisibility(View.VISIBLE);
            exitButton.setVisibility(View.VISIBLE);
            retryButton.requestFocus();
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQUEST_FILE_CHOOSER) {
            Log.d(TAG, "onActivityResult request=" + requestCode + " result=" + resultCode);
            ValueCallback<Uri[]> callback = fileChooserCallback;
            fileChooserCallback = null;
            Uri[] uris = resultCode == RESULT_OK ? collectFileUris(data) : null;
            if (callback != null) {
                callback.onReceiveValue(uris);
                return;
            }
            if (uris != null && uris.length > 0) {
                readPickedSourceText(uris[0]);
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private void launchChooserIntent(ValueCallback<Uri[]> callback) {
        if (fileChooserCallback != null) {
            fileChooserCallback.onReceiveValue(null);
        }
        fileChooserCallback = callback;
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("text/javascript");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"text/javascript", "application/javascript"});
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            Log.d(TAG, "chooser launched via java intent type=" + intent.getType());
            startActivityForResult(intent, REQUEST_FILE_CHOOSER);
        } catch (Exception error) {
            Log.e(TAG, "java chooser failed", error);
            fileChooserCallback = null;
        }
    }

    private void readPickedSourceText(Uri uri) {
        executor.execute(() -> {
            try {
                final String name = queryDisplayName(uri);
                final String text = readUriText(uri);
                Log.d(TAG, "picked source name=" + name + " bytes=" + text.length());
                mainHandler.post(() -> {
                    if (destroyed) {
                        return;
                    }
                    String script = "window.__yiqiTvReceiveSource && window.__yiqiTvReceiveSource("
                            + JSONObject.quote(name) + "," + JSONObject.quote(text) + ");";
                    webView.evaluateJavascript(script, null);
                });
            } catch (Exception error) {
                Log.e(TAG, "read picked source failed", error);
                final String message = error.getMessage() == null ? "read failed" : error.getMessage();
                mainHandler.post(() -> {
                    if (destroyed) {
                        return;
                    }
                    webView.evaluateJavascript(
                            "window.__yiqiTvSourceError && window.__yiqiTvSourceError("
                                    + JSONObject.quote(message) + ");", null);
                });
            }
        });
    }

    private String queryDisplayName(Uri uri) {
        String name = "";
        try (android.database.Cursor cursor = getContentResolver().query(
                uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String value = cursor.getString(index);
                    if (value != null && !value.isEmpty()) {
                        name = value;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return name;
    }

    private String readUriText(Uri uri) throws IOException {
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input == null) {
                throw new IOException("cannot open picked file");
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static Uri[] collectFileUris(Intent data) {
        if (data == null) {
            return null;
        }
        ClipData clipData = data.getClipData();
        if (clipData != null) {
            Uri[] uris = new Uri[clipData.getItemCount()];
            boolean any = false;
            for (int i = 0; i < clipData.getItemCount(); i++) {
                Uri uri = clipData.getItemAt(i).getUri();
                if (uri != null) {
                    uris[i] = uri;
                    any = true;
                }
            }
            if (any) {
                return uris;
            }
        }
        Uri single = data.getData();
        return single != null ? new Uri[]{single} : null;
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && Build.VERSION.SDK_INT >= 19) {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            final String action = keyActionFor(event.getKeyCode());
            if (action != null) {
                Log.d(TAG, "activity key=" + event.getKeyCode() + " action=" + action);
                if (handleTvKey(action)) {
                    return true;
                }
                if ("back".equals(action)) {
                    if (webView != null && webView.canGoBack()) {
                        webView.goBack();
                        return true;
                    }
                    requestExitFromWeb();
                    return true;
                }
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) {
            webView.onPause();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            webView.requestFocus();
        }
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        if (fileChooserCallback != null) {
            fileChooserCallback.onReceiveValue(null);
            fileChooserCallback = null;
        }
        if (webView != null) {
            webView.setWebViewClient(null);
            webView.stopLoading();
            webView.loadUrl("about:blank");
            webView.destroy();
        }
        executor.shutdownNow();
        super.onDestroy();
    }

    /** Bridge exposed to the TV page as window.yiqiTv. */
    private static final class TvBridge {
        private final MainActivity activity;

        TvBridge(MainActivity activity) {
            this.activity = activity;
        }

        @JavascriptInterface
        public void exit() {
            activity.mainHandler.post(() -> activity.exitApp());
        }

        @JavascriptInterface
        public void pickSourceFile() {
            activity.mainHandler.post(() -> activity.launchChooserIntent(null));
        }


        @JavascriptInterface
        public void setEditable(boolean editable) {
            activity.webViewEditable = editable;
        }

        @JavascriptInterface
        public int getVolume() {
            try {
                android.media.AudioManager audioManager = (android.media.AudioManager) activity.getSystemService(Activity.AUDIO_SERVICE);
                int max = audioManager.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC);
                int current = audioManager.getStreamVolume(android.media.AudioManager.STREAM_MUSIC);
                return max > 0 ? Math.round((current * 100f) / max) : 0;
            } catch (Exception error) {
                return -1;
            }
        }

        @JavascriptInterface
        public void setVolume(int percent) {
            activity.mainHandler.post(() -> {
                try {
                    android.media.AudioManager audioManager = (android.media.AudioManager) activity.getSystemService(Activity.AUDIO_SERVICE);
                    int max = audioManager.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC);
                    int target = max > 0 ? Math.round((Math.max(0, Math.min(100, percent)) * max) / 100f) : 0;
                    audioManager.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, target, 0);
                } catch (Exception error) { /* ignore */ }
            });
        }
    }


    private static final class FileChooserWebChromeClient extends WebChromeClient {
        private final MainActivity activity;

        FileChooserWebChromeClient(MainActivity activity) {
            this.activity = activity;
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
            Log.d(TAG, "console: level=" + consoleMessage.messageLevel()
                    + " source=" + consoleMessage.sourceId()
                    + ":" + consoleMessage.lineNumber()
                    + " message=" + consoleMessage.message());
            return true;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
            Log.d(TAG, "onShowFileChooser accept=" + String.join(",", fileChooserParams.getAcceptTypes()));
            Log.d(TAG, "onShowFileChooser mode=" + fileChooserParams.getMode());
            if (activity.fileChooserCallback != null) {
                activity.fileChooserCallback.onReceiveValue(null);
            }
            activity.fileChooserCallback = filePathCallback;
            try {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                String primaryType = "*/*";
                String[] acceptTypes = fileChooserParams.getAcceptTypes();
                if (acceptTypes != null && acceptTypes.length > 0) {
                    ArrayList<String> mimeTypes = new ArrayList<>();
                    for (String raw : acceptTypes) {
                        String type = raw == null ? "" : raw.trim();
                        if (!type.isEmpty() && type.indexOf('/') > 0) {
                            mimeTypes.add(type);
                        }
                    }
                    if (!mimeTypes.isEmpty()) {
                        primaryType = mimeTypes.get(0);
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toArray(new String[0]));
                    }
                }
                intent.setType(primaryType);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                Log.d(TAG, "chooser intent action=" + intent.getAction() + " type=" + intent.getType());
                activity.startActivityForResult(intent, REQUEST_FILE_CHOOSER);
                Log.d(TAG, "chooser launched via WebChromeClient intent");
                return true;
            } catch (Exception error) {
                Log.w(TAG, "chooser intent failed, falling back to */*", error);
                try {
                    Intent fallback = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    fallback.addCategory(Intent.CATEGORY_OPENABLE);
                    fallback.setType("*/*");
                    fallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    activity.startActivityForResult(fallback, REQUEST_FILE_CHOOSER);
                    Log.d(TAG, "chooser launched via fallback */*");
                    return true;
                } catch (Exception fallbackError) {
                    Log.e(TAG, "fallback chooser failed", fallbackError);
                    activity.fileChooserCallback = null;
                    filePathCallback.onReceiveValue(null);
                    return false;
                }
            }
        }
    }
}
