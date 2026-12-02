package com.bs8763.bossalarm;

import android.app.Activity;
import android.provider.Settings;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Build;
import android.app.AlertDialog;
import android.os.Bundle;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceResponse;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.ValueCallback;
import java.io.ByteArrayInputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.Collections;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import android.webkit.WebSettings;
import android.webkit.SslErrorHandler;
import android.net.http.SslError;
import android.net.Uri;
import android.content.Intent;
import android.widget.Toast;

/** Android shell serving its bundled board UI with a same-origin HTTPS API. */
public class MainActivity extends Activity {
    private static final int EXPORT_REQUEST = 4104;
    private static final int IMPORT_REQUEST = 4105;
    private WebView board;
    private String origin;
    private WebMessagePort sessionPort;
    private String pendingExport;
    private ValueCallback<Uri[]> importCallback;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        origin = BuildConfig.APP_URL.replaceAll("/+$", "");
        Uri base = Uri.parse(origin);
        if (!"https".equalsIgnoreCase(base.getScheme()) || base.getHost() == null) {
            new AlertDialog.Builder(this).setMessage("HTTPS 서버 주소가 올바르지 않습니다.")
                .setPositiveButton("종료", (d,w) -> finish()).show();
            return;
        }
        board = new WebView(this);
        board.setBackgroundColor(0xff09090c);
        board.getSettings().setJavaScriptEnabled(true);
        board.getSettings().setDomStorageEnabled(true);
        board.getSettings().setAllowFileAccess(false);
        board.getSettings().setAllowContentAccess(false);
        board.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        board.getSettings().setCacheMode(WebSettings.LOAD_DEFAULT);
        board.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!sameOrigin(uri) || !"GET".equalsIgnoreCase(request.getMethod())) return null;
                String path = uri.getPath();
                String name;
                String mime;
                if ("/".equals(path) || "/index.html".equals(path)) { name = "index.html"; mime = "text/html"; }
                else if ("/style.css".equals(path)) { name = "style.css"; mime = "text/css"; }
                else if ("/onestore-final.css".equals(path)) { name = "onestore-final.css"; mime = "text/css"; }
                else if ("/app.js".equals(path)) { name = "app.js"; mime = "application/javascript"; }
                else if ("/boss-icon.svg".equals(path)) { name = "boss-icon.svg"; mime = "image/svg+xml"; }
                else if ("/manifest.webmanifest".equals(path)) { name = "manifest.webmanifest"; mime = "application/manifest+json"; }
                else return null; // API requests remain on the configured HTTPS server.
                try {
                    if ("text/html".equals(mime)) {
                        return new WebResourceResponse(mime, "UTF-8", 200, "OK", Collections.singletonMap(
                            "Content-Security-Policy", "default-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"),
                            getAssets().open(name));
                    }
                    return new WebResourceResponse(mime, "UTF-8", getAssets().open(name));
                } catch (IOException error) {
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(),
                        new ByteArrayInputStream(new byte[0]));
                }
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (request.isForMainFrame() && isBundledPage(uri)) return false;
                if (request.isForMainFrame() && request.hasGesture() && "https".equalsIgnoreCase(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (Exception e) { Toast.makeText(MainActivity.this, "외부 링크를 열 수 없습니다.", Toast.LENGTH_SHORT).show(); }
                }
                return true;
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                closeSessionPort();
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (sessionPort != null || !isBundledPage(url) || !isBundledPage(view.getUrl())) return;
                WebMessagePort[] channel = view.createWebMessageChannel();
                sessionPort = channel[0];
                sessionPort.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override public void onMessage(WebMessagePort port, WebMessage message) {
                        if (port == sessionPort && isBundledPage(view.getUrl())) {
                            handleBoardMessage(port, message.getData());
                        }
                    }
                });
                view.postWebMessage(new WebMessage("bossalarm-session", new WebMessagePort[]{channel[1]}), Uri.parse(origin));
            }

            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle("보안 연결 오류")
                    .setMessage("서버 인증서를 확인할 수 없어 연결을 차단했습니다.")
                    .setPositiveButton("확인", null).show();
            }
        });
        board.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                        FileChooserParams params) {
                if (!isBundledPage(view.getUrl()) || importCallback != null) {
                    callback.onReceiveValue(null);
                    return true;
                }
                importCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/json");
                try {
                    startActivityForResult(intent, IMPORT_REQUEST);
                } catch (android.content.ActivityNotFoundException unavailable) {
                    importCallback = null;
                    callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "파일을 선택할 수 없습니다.", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        root.setBackgroundColor(0xff09090c);
        root.addView(board, new android.widget.FrameLayout.LayoutParams(
            android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets safe = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                    | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return android.view.WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        board.post(() -> {
            try {
                createBossNotificationChannels();
                sendAlarmStatus();
            } catch (RuntimeException failure) {
                android.util.Log.w("BossAlarm", "Unable to initialize notifications", failure);
            }
        });
        board.loadUrl(origin + "/");
    }

    @Override protected void onResume() {
        super.onResume();
        try {
            BossAlarmReceiver.restore(this);
            BossAlarmSync.reapply(this);
            BossAlarmSync.updateJobs(this, true);
        } catch (RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to refresh alarm settings", failure);
        }
        sendAlarmStatus();
    }

    private void closeSessionPort() {
        if (sessionPort != null) {
            sessionPort.close();
            sessionPort = null;
        }
    }

    private void handleBoardMessage(WebMessagePort port, String raw) {
        if (raw == null || raw.length() > 2_000_000) return;
        try {
            JSONObject message = new JSONObject(raw);
            switch (message.getString("action")) {
                case "read" -> {
                    String session = BossSessionStore.read(this);
                    JSONObject response = new JSONObject()
                        .put("session", session == null ? JSONObject.NULL : session)
                        .put("version", BuildConfig.VERSION_NAME).put("versionCode", BuildConfig.VERSION_CODE);
                    port.postMessage(new WebMessage(response.toString()));
                }
                case "save" -> {
                    if (BossSessionStore.save(this, message.getString("session"))) {
                        BossAlarmSync.updateJobs(this, false);
                    } else {
                        Toast.makeText(this, "자동 로그인 정보를 저장할 수 없습니다.", Toast.LENGTH_SHORT).show();
                    }
                }
                case "clear" -> {
                    BossAlarmSync.clearSession(this);
                    sendAlarmStatus();
                }
                case "alarmStatus" -> sendAlarmStatus();
                case "alarmSettings" -> showBossAlarmSettings();
                case "notificationSettings" -> openSystemSettings(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
                case "batterySettings" -> openSystemSettings(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                case "testAlarm" -> {
                    boolean posted = BossAlarmReceiver.testNotification(this);
                    Toast.makeText(this, posted ? "테스트 알림을 보냈습니다."
                        : "알림 권한과 알림 채널 설정을 확인하세요.", Toast.LENGTH_SHORT).show();
                    sendAlarmStatus();
                }
                case "syncAlarms" -> {
                    if (BossSessionStore.read(this) != null) {
                        BossAlarmSync.apply(this, message.getJSONArray("bosses"), message.optBoolean("maintenance"),
                            message.optString("serverTime", null));
                    }
                    sendAlarmStatus();
                }
                case "exportCsv" -> exportDocument(message.getString("csv"), "text/csv", "boss-history-", ".csv");
                case "exportBackup" -> exportDocument(message.getString("backup"), "application/json", "boss-backup-", ".json");
                default -> { }
            }
        } catch (JSONException | RuntimeException invalid) {
            android.util.Log.w("BossAlarm", "Unable to handle board message", invalid);
        }
    }

    private void sendAlarmStatus() {
        if (sessionPort == null || board == null || !isBundledPage(board.getUrl())) return;
        try {
            android.os.PowerManager power = getSystemService(android.os.PowerManager.class);
            int mask = BossAlarmPlan.channelMask(BossAlarmPlan.settings(this));
            JSONObject state = new JSONObject()
                .put("enabled", BossAlarmReceiver.enabled(this))
                .put("permitted", BossAlarmReceiver.canNotify(this))
                .put("channelAllowed", BossAlarmReceiver.canNotifyChannel(this, mask))
                .put("batteryExempt", power == null ? JSONObject.NULL : power.isIgnoringBatteryOptimizations(getPackageName()))
                .put("exact", BossAlarmReceiver.canScheduleExactly(this))
                .put("next", BossAlarmReceiver.nextAlarm(this));
            sessionPort.postMessage(new WebMessage(new JSONObject().put("alarmStatus", state).toString()));
        } catch (JSONException | RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to report alarm state", failure);
        }
    }

    private void openSystemSettings(Intent intent) {
        try {
            startActivity(intent);
        } catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
            try {
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + getPackageName())));
            } catch (android.content.ActivityNotFoundException | SecurityException fallbackUnavailable) {
                Toast.makeText(this, "시스템 설정을 열 수 없습니다.", Toast.LENGTH_SHORT).show();
            }
        }
    }

    private void exportDocument(String content, String mime, String prefix, String extension) {
        if (pendingExport != null || BossSessionStore.read(this) == null) return;
        pendingExport = content;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime).putExtra(Intent.EXTRA_TITLE, prefix + LocalDate.now() + extension);
        try {
            startActivityForResult(intent, EXPORT_REQUEST);
        } catch (android.content.ActivityNotFoundException unavailable) {
            pendingExport = null;
            Toast.makeText(this, "저장할 파일 위치를 선택할 수 없습니다.", Toast.LENGTH_SHORT).show();
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == IMPORT_REQUEST && importCallback != null) {
            ValueCallback<Uri[]> callback = importCallback;
            importCallback = null;
            callback.onReceiveValue(resultCode == RESULT_OK && data != null && data.getData() != null
                ? new Uri[]{data.getData()} : null);
        }
        if (requestCode != EXPORT_REQUEST) return;
        String content = pendingExport;
        pendingExport = null;
        if (content == null || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri target = data.getData();
        new Thread(() -> {
            String result;
            try (OutputStream output = getContentResolver().openOutputStream(target)) {
                if (output == null) throw new IOException("Unable to open selected document");
                output.write(content.getBytes(StandardCharsets.UTF_8));
                result = "파일을 저장했습니다.";
            } catch (IOException | SecurityException failure) {
                result = "파일을 저장할 수 없습니다.";
            }
            String status = result;
            runOnUiThread(() -> Toast.makeText(this, status, Toast.LENGTH_SHORT).show());
        }, "boss-export").start();
    }

    private void showBossAlarmSettings() {
        boolean enabled = BossAlarmReceiver.enabled(this);
        new AlertDialog.Builder(this)
            .setTitle("전체 보스 알림")
            .setMessage(enabled ? "현재 ON · 백그라운드에서도 출현 시간 동기화" : "현재 OFF · 자동 멍과 서버 동기화는 유지됩니다.")
            .setPositiveButton(enabled ? "OFF" : "ON", (dialog, which) -> {
                boolean saved = BossAlarmReceiver.setEnabled(this, !enabled);
                if (saved) {
                    if (!enabled) requestBossNotificationPermission();
                    BossAlarmSync.reapply(this);
                    BossAlarmSync.updateJobs(this, !enabled);
                    sendAlarmStatus();
                }
                Toast.makeText(this, saved ? (!enabled ? "알림 설정 ON" : "알림 설정 OFF") : "설정 저장 실패", Toast.LENGTH_SHORT).show();
            })
            .setNeutralButton("세부 설정", (dialog, which) -> new AlertDialog.Builder(this)
                .setTitle("보스 알림 세부 설정")
                .setItems(new String[]{"알림 시간", "소리 및 진동", "보스별 알림", "방해금지 시간", "정확한 알림 권한"}, (d, index) -> {
                    if (index == 0) showAlarmLeadSettings();
                    else if (index == 1) showAlarmSoundSettings();
                    else if (index == 2) showIndividualAlarmSettings();
                    else if (index == 3) showQuietHoursSettings();
                    else requestExactAlarmPermission();
                }).setNegativeButton("닫기", null).show())
            .setNegativeButton("닫기", null).show();
    }

    private void showQuietHoursSettings() {
        android.content.SharedPreferences prefs = getSharedPreferences("boss_alarm_settings", MODE_PRIVATE);
        int start = BossAlarmPlan.readInt(prefs, "quiet_start", -1), end = BossAlarmPlan.readInt(prefs, "quiet_end", -1);
        String status = start >= 0 && end >= 0 && start != end
            ? String.format(java.util.Locale.KOREA, "%02d:%02d ~ %02d:%02d", start / 60, start % 60, end / 60, end % 60)
            : "OFF";
        new AlertDialog.Builder(this).setTitle("방해금지 시간").setMessage("현재 " + status + " · 단말 현지 시간 기준")
            .setPositiveButton("시간 설정", (d, w) -> new android.app.TimePickerDialog(this, (v, h, m) -> {
                int chosenStart = h * 60 + m;
                new android.app.TimePickerDialog(this, (v2, h2, m2) -> {
                    int chosenEnd = h2 * 60 + m2;
                    if (chosenStart == chosenEnd) {
                        Toast.makeText(this, "시작과 종료 시간을 다르게 선택하세요.", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    boolean saved = prefs.edit().putInt("quiet_start", chosenStart).putInt("quiet_end", chosenEnd).commit();
                    Toast.makeText(this, saved ? "방해금지 시간 저장" : "설정 저장 실패", Toast.LENGTH_SHORT).show();
                }, end >= 0 && end < 1440 ? end / 60 : 7, end >= 0 && end < 1440 ? end % 60 : 0, true).show();
            }, start >= 0 && start < 1440 ? start / 60 : 23, start >= 0 && start < 1440 ? start % 60 : 0, true).show())
            .setNeutralButton("OFF", (d, w) -> {
                boolean saved = prefs.edit().remove("quiet_start").remove("quiet_end").commit();
                Toast.makeText(this, saved ? "방해금지 OFF" : "설정 저장 실패", Toast.LENGTH_SHORT).show();
            }).setNegativeButton("닫기", null).show();
    }

    private void showIndividualAlarmSettings() {
        JSONArray rows = BossAlarmSync.currentBosses();
        if (rows == null || rows.length() == 0) {
            Toast.makeText(this, "보스 목록을 불러올 수 없습니다.", Toast.LENGTH_SHORT).show();
            return;
        }
        java.util.ArrayList<String> ids = new java.util.ArrayList<>();
        java.util.ArrayList<String> labels = new java.util.ArrayList<>();
        android.content.SharedPreferences prefs = BossAlarmPlan.settings(this);
        try {
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.getJSONObject(i);
                String id = row.getString("id"), name = row.getString("name");
                if (id.isEmpty() || id.length() > 128 || name.length() > 128 || ids.contains(id) || row.optBoolean("hidden")) continue;
                ids.add(id);
                labels.add(name);
            }
        } catch (JSONException invalid) {
            Toast.makeText(this, "보스 목록을 불러올 수 없습니다.", Toast.LENGTH_SHORT).show();
            return;
        }
        boolean[] checked = new boolean[ids.size()];
        for (int i = 0; i < ids.size(); i++) checked[i] = BossAlarmPlan.readBoolean(prefs, "boss_enabled:" + ids.get(i), true);
        new AlertDialog.Builder(this).setTitle("보스별 알림")
            .setMultiChoiceItems(labels.toArray(new String[0]), checked, (d, i, on) -> checked[i] = on)
            .setPositiveButton("저장", (d, w) -> {
                android.content.SharedPreferences.Editor edit = prefs.edit();
                for (int i = 0; i < ids.size(); i++) edit.putBoolean("boss_enabled:" + ids.get(i), checked[i]);
                if (edit.commit()) {
                    for (int i = 0; i < ids.size(); i++) {
                        if (!checked[i]) BossAlarmReceiver.cancelBoss(this, ids.get(i));
                    }
                    BossAlarmSync.reapply(this);
                    sendAlarmStatus();
                } else Toast.makeText(this, "설정 저장 실패", Toast.LENGTH_SHORT).show();
            }).setNegativeButton("취소", null).show();
    }

    private void showAlarmLeadSettings() {
        android.content.SharedPreferences prefs = BossAlarmPlan.settings(this);
        String[] labels = {"30분 전", "10분 전", "5분 전", "1분 전", "정각"};
        int current = BossAlarmPlan.leadMask(prefs);
        boolean[] checked = new boolean[labels.length];
        for (int i = 0; i < labels.length; i++) checked[i] = (current & (1 << i)) != 0;
        new AlertDialog.Builder(this).setTitle("보스 알림 시간")
            .setMultiChoiceItems(labels, checked, (d, i, on) -> checked[i] = on)
            .setPositiveButton("저장", (d, w) -> {
                int selected = 0;
                for (int i = 0; i < checked.length; i++) {
                    if (checked[i]) selected |= 1 << i;
                }
                boolean saved = prefs.edit().putInt("lead_mask", selected).commit();
                if (saved) { BossAlarmSync.reapply(this); sendAlarmStatus(); }
                Toast.makeText(this, saved ? "알림 시간 저장" : "설정 저장 실패", Toast.LENGTH_SHORT).show();
            })
            .setNegativeButton("취소", null).show();
    }

    private void requestExactAlarmPermission() {
        if (BossAlarmReceiver.canScheduleExactly(this)) {
            Toast.makeText(this, "정확한 알림 권한 ON", Toast.LENGTH_SHORT).show();
            return;
        }
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    Uri.parse("package:" + getPackageName())));
            } catch (android.content.ActivityNotFoundException unavailable) {
                Toast.makeText(this, "정확한 알림 설정을 열 수 없습니다.", Toast.LENGTH_SHORT).show();
            }
        }
    }

    private void showAlarmSoundSettings() {
        android.content.SharedPreferences prefs = getSharedPreferences("boss_alarm_settings", MODE_PRIVATE);
        String[] labels = {"무음 · 진동 없음", "소리만", "진동만", "소리 + 진동"};
        int selected = BossAlarmPlan.readInt(prefs, "channel_mask", 3);
        final int[] choice = {selected >= 0 && selected <= 3 ? selected : 3};
        new AlertDialog.Builder(this)
            .setTitle("보스 알림 소리 및 진동")
            .setSingleChoiceItems(labels, choice[0], (dialog, which) -> choice[0] = which)
            .setPositiveButton("저장", (dialog, which) -> {
                boolean saved = prefs.edit().putInt("channel_mask", choice[0]).commit();
                if (saved) { BossAlarmSync.reapply(this); sendAlarmStatus(); }
                Toast.makeText(this, saved ? "소리 및 진동 설정 저장" : "설정 저장 실패", Toast.LENGTH_SHORT).show();
            })
            .setNegativeButton("취소", null).show();
    }

    private void createBossNotificationChannels() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        for (int mask = 0; mask < 4; mask++) {
            boolean sound = (mask & 1) != 0;
            boolean vibration = (mask & 2) != 0;
            String id = "boss_alarm_" + mask;
            String label = "보스 알림 (" + (sound ? "소리" : "무음") + ", " + (vibration ? "진동" : "진동 없음") + ")";
            NotificationChannel channel = new NotificationChannel(id, label, NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription("선택한 보스 출현 시간 알림");
            channel.enableVibration(vibration);
            if (!sound) channel.setSound(null, null);
            manager.createNotificationChannel(channel);
        }
    }

    // Invoke only from an explicit user action enabling notifications.
    private void requestBossNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 4101);
        }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == 4101) {
            BossAlarmSync.reapply(this);
            BossAlarmSync.updateJobs(this, true);
            sendAlarmStatus();
        }
    }

    private boolean isBundledPage(String url) {
        return url != null && isBundledPage(Uri.parse(url));
    }

    private boolean isBundledPage(Uri uri) {
        return sameOrigin(uri) && ("/".equals(uri.getPath()) || "/index.html".equals(uri.getPath()));
    }

    private boolean sameOrigin(Uri uri) {
        Uri base = Uri.parse(origin);
        int port = uri.getPort() == -1 ? 443 : uri.getPort();
        int basePort = base.getPort() == -1 ? 443 : base.getPort();
        return "https".equalsIgnoreCase(uri.getScheme())
            && base.getHost().equalsIgnoreCase(uri.getHost()) && port == basePort;
    }

    @Override public void onBackPressed() {
        if (board != null && board.canGoBack()) board.goBack();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        closeSessionPort();
        if (importCallback != null) importCallback.onReceiveValue(null);
        if (board != null) { board.destroy(); board = null; }
        super.onDestroy();
    }
}
