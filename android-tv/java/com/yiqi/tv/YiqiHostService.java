package com.yiqi.tv;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.IBinder;
import android.system.Os;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 前台服务：让应用进入后台后进程也不会被系统冻结/回收，
 * 从而保证内置局域网点歌主机持续在线（手机扫码/点歌不断连）。
 * 服务是 node 主机的唯一启动者；进程被杀后服务被系统重启时会自动把主机拉起来。
 */
public class YiqiHostService extends Service {

    private static final String TAG = "YiqiTV";
    private static final int SERVER_PORT = 3000;
    private static final String SERVER_BASE = "http://127.0.0.1:" + SERVER_PORT + "/";
    private static final String ASSET_NODE_DIR = "node-project";
    private static final String DATA_DIR_NAME = "node-data";
    private static final String PREFS_NAME = "yiqi_tv_runtime";
    private static final String NODE_MARKER_KEY = "node_copy_marker";
    private static final String CHANNEL_ID = "yiqi_host_service";
    private static final int NOTIFICATION_ID = 1;
    private static final long START_TIMEOUT_MS = 30_000;

    private volatile boolean nodeStarted = false;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(NOTIFICATION_ID, buildNotification());
        startHostIfNeeded();
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "一起听主机服务", NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification() {
        Intent launch = new Intent(this, MainActivity.class);
        PendingIntent pending = PendingIntent.getActivity(
                this, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.ic_launcher)
                .setContentTitle("一起听 TV")
                .setContentText("局域网点歌主机运行中")
                .setOngoing(true)
                .setContentIntent(pending);
        return builder.build();
    }

    private void startHostIfNeeded() {
        if (nodeStarted) {
            return;
        }
        nodeStarted = true;
        new Thread(() -> {
            if (serverReady()) {
                return;
            }
            try {
                File nodeProject = prepareNodeProject();
                File dataDir = new File(getFilesDir(), DATA_DIR_NAME);
                if (!dataDir.exists() && !dataDir.mkdirs()) {
                    throw new IOException("无法创建数据目录");
                }
                try {
                    Os.setenv("TMPDIR", getCacheDir().getAbsolutePath(), true);
                } catch (Exception ignored) {
                }
                try {
                    Class.forName("com.yiqi.tv.NativeNodeBridge");
                } catch (Throwable loadError) {
                    throw new IOException("原生运行环境加载失败：" + (loadError.getMessage() == null ? loadError.toString() : loadError.getMessage()));
                }
                new Thread(() -> NativeNodeBridge.startNode(
                        new String[]{
                                "node",
                                new File(nodeProject, "bootstrap.cjs").getAbsolutePath()
                        },
                        nodeProject.getAbsolutePath(),
                        dataDir.getAbsolutePath(),
                        true
                ), "yiqi-node").start();

                long deadline = System.currentTimeMillis() + START_TIMEOUT_MS;
                while (System.currentTimeMillis() < deadline) {
                    if (serverReady()) {
                        return;
                    }
                    Thread.sleep(300);
                }
                Log.w(TAG, "host service: node did not become ready within timeout");
            } catch (Throwable error) {
                Log.e(TAG, "host service: start node failed", error);
            }
        }, "yiqi-host-start").start();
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
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                }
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
}
