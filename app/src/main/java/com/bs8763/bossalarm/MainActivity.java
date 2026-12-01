package com.bs8763.bossalarm;

import android.app.Activity;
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
import java.io.IOException;
import android.webkit.WebSettings;
import android.webkit.SslErrorHandler;
import android.net.http.SslError;
import android.net.Uri;
import android.content.Intent;
import android.widget.Toast;

/**
 * Android shell for the same HTTPS clan board used by the Discord bot.
 * No JavaScript bridge, credential storage, or cleartext fallback.
 */
public class MainActivity extends Activity {
    private WebView board;
    private String origin;
    private final android.os.Handler alarmHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final java.util.Map<String, String> alarmSnapshot = new java.util.HashMap<>();
    private boolean alarmPolling;
    private final Runnable alarmPoll = new Runnable() {
        @Override public void run() {
            if (!alarmPolling) return;
            syncBoardAlarms();
            alarmHandler.postDelayed(this, 15000L);
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        origin = BuildConfig.APP_URL.replaceAll("/+$", "");
        Uri base = Uri.parse(origin);
        if (!"https".equalsIgnoreCase(base.getScheme()) || base.getHost() == null) {
            new AlertDialog.Builder(this).setMessage("HTTPS 서버 주소가 올바르지 않습니다.")
                .setPositiveButton("종료", (d,w) -> finish()).show();
            return;
        }
        createBossNotificationChannels();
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
                else if (path != null && path.matches("^/boss-portraits/[^/\\\\]+\\.(webp|png|jpg|jpeg)$")) {
                    name = path.substring(1);
                    String extension = name.substring(name.lastIndexOf('.') + 1);
                    mime = "jpg".equals(extension) || "jpeg".equals(extension) ? "image/jpeg" : "image/" + extension;
                }
                else return null; // API requests remain on the configured HTTPS server.
                try { return new WebResourceResponse(mime, "UTF-8", getAssets().open(name)); }
                catch (IOException e) { return null; }
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                // Only a deliberate top-level action on the configured board may request permission.
                if ("bossalarm".equals(uri.getScheme())) {
                    if (request.isForMainFrame() && request.hasGesture()
                        && sameOrigin(Uri.parse(view.getUrl() == null ? "" : view.getUrl()))
                        && "local".equals(uri.getHost())) {
                        if ("/permission".equals(uri.getPath())) requestBossNotificationPermission();
                        else if ("/settings".equals(uri.getPath())) showBossAlarmSettings();
                    }
                    return true;
                }
                if (sameOrigin(uri)) return false;
                if ("https".equalsIgnoreCase(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (Exception e) { Toast.makeText(MainActivity.this, "외부 링크를 열 수 없습니다.", Toast.LENGTH_SHORT).show(); }
                }
                return true;
            }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle("보안 연결 오류")
                    .setMessage("서버 인증서를 확인할 수 없어 연결을 차단했습니다.")
                    .setPositiveButton("확인", null).show();
            }
        });
        board.setWebChromeClient(new WebChromeClient());
        setContentView(board);
        board.loadUrl(origin + "/");
    }

    @Override protected void onResume() {
        super.onResume();
        alarmPolling = true;
        alarmHandler.removeCallbacks(alarmPoll);
        alarmHandler.post(alarmPoll);
    }

    @Override protected void onPause() {
        alarmPolling = false;
        alarmHandler.removeCallbacks(alarmPoll);
        super.onPause();
    }

    // Read only the authenticated board's in-memory boss times, never its password.
    private void syncBoardAlarms() {
        if (board == null || !BossAlarmReceiver.enabled(this)) {
            alarmSnapshot.clear();
            return;
        }
        if (!sameOrigin(Uri.parse(board.getUrl() == null ? "" : board.getUrl()))) return;
        board.evaluateJavascript("(function(){try{if(typeof key==='undefined'||!key)return 'logged-out';"
            + "if(typeof bosses==='undefined'||!Array.isArray(bosses))return null;"
            + "return bosses.map(b=>({id:String(b.id),name:String(b.name),time:b.time?Date.parse(b.time):null}));"
            + "}catch(e){return null;}})()", value -> {
            if (!alarmPolling || board == null || !BossAlarmReceiver.enabled(this)) return;
            if (!sameOrigin(Uri.parse(board.getUrl() == null ? "" : board.getUrl()))) return;
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                    != android.content.pm.PackageManager.PERMISSION_GRANTED) return;
            if ("\"logged-out\"".equals(value)) {
                BossAlarmReceiver.cancelAll(this);
                alarmSnapshot.clear();
                return;
            }
            if (value == null || "null".equals(value)) return;
            try {
                org.json.JSONArray rows = new org.json.JSONArray(value);
                if (rows.length() > 256) return;
                android.content.SharedPreferences prefs = getSharedPreferences("boss_alarm_settings", MODE_PRIVATE);
                int lead = prefs.getInt("lead_minutes", 0);
                if (lead != 0 && lead != 1 && lead != 5 && lead != 10 && lead != 30) lead = 0;
                int mask = prefs.getInt("channel_mask", 3);
                if (mask < 0 || mask > 3) mask = 3;
                long now = System.currentTimeMillis();
                java.util.Map<String, String> next = new java.util.HashMap<>();
                for (int i = 0; i < rows.length(); i++) {
                    org.json.JSONObject row = rows.getJSONObject(i);
                    String id = row.getString("id"), name = row.getString("name");
                    if (id.isEmpty() || id.length() > 128 || name.length() > 128) continue;
                    if (!prefs.getBoolean("boss_enabled:" + id, true)) continue;
                    long spawn = row.optLong("time", 0L);
                    int minutes = lead;
                    if ("네크로맨서".equals(name)) {
                        java.util.Calendar kst = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("Asia/Seoul"));
                        kst.setTimeInMillis(now);
                        kst.set(java.util.Calendar.MINUTE, 0);
                        kst.set(java.util.Calendar.SECOND, 0);
                        kst.set(java.util.Calendar.MILLISECOND, 0);
                        do { kst.add(java.util.Calendar.HOUR_OF_DAY, 1); }
                        while (kst.get(java.util.Calendar.HOUR_OF_DAY) % 2 == 0);
                        spawn = kst.getTimeInMillis();
                        minutes = 0;
                    }
                    long at = spawn - minutes * 60000L;
                    if (at <= now || at > now + 366L * 86400000L) continue;
                    String alarmKey = "board:" + id;
                    String signature = at + ":" + mask + ":" + name;
                    next.put(alarmKey, signature);
                    if (!signature.equals(alarmSnapshot.get(alarmKey))) {
                        BossAlarmReceiver.schedule(this, alarmKey, name + (minutes == 0 ? " 출현" : " 출현 " + minutes + "분 전"), at, mask);
                    }
                }
                for (String old : alarmSnapshot.keySet()) {
                    if (!next.containsKey(old)) BossAlarmReceiver.cancel(this, old);
                }
                alarmSnapshot.clear();
                alarmSnapshot.putAll(next);
            } catch (org.json.JSONException ignored) {
                // Keep the last valid schedule on malformed or incomplete board data.
            }
        });
    }

    private void showBossAlarmSettings() {
        boolean enabled = BossAlarmReceiver.enabled(this);
        new AlertDialog.Builder(this)
            .setTitle("전체 보스 알림")
            .setMessage(enabled ? "현재 ON · 앱 실행 중 출현 시간 동기화" : "현재 OFF · 자동 멍과 서버 동기화는 유지됩니다.")
            .setPositiveButton(enabled ? "OFF" : "ON", (dialog, which) -> {
                boolean saved = BossAlarmReceiver.setEnabled(this, !enabled);
                if (saved) {
                    alarmSnapshot.clear();
                    if (!enabled) requestBossNotificationPermission();
                    syncBoardAlarms();
                }
                Toast.makeText(this, saved ? (!enabled ? "알림 설정 ON" : "알림 설정 OFF") : "설정 저장 실패", Toast.LENGTH_SHORT).show();
            })
            .setNeutralButton("세부 설정", (dialog, which) -> new AlertDialog.Builder(this)
                .setTitle("보스 알림 세부 설정")
                .setItems(new String[]{"알림 시간", "소리 및 진동", "보스별 알림", "방해금지 시간"}, (d, index) -> {
                    if (index == 0) showAlarmLeadSettings();
                    else if (index == 1) showAlarmSoundSettings();
                    else if (index == 2) showIndividualAlarmSettings();
                    else showQuietHoursSettings();
                }).setNegativeButton("닫기", null).show())
            .setNegativeButton("닫기", null).show();
    }

    private void showQuietHoursSettings() {
        android.content.SharedPreferences prefs = getSharedPreferences("boss_alarm_settings", MODE_PRIVATE);
        int start = prefs.getInt("quiet_start", -1), end = prefs.getInt("quiet_end", -1);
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
        if (board == null || !sameOrigin(Uri.parse(board.getUrl() == null ? "" : board.getUrl()))) return;
        board.evaluateJavascript("(function(){try{if(typeof key==='undefined'||!key||typeof bosses==='undefined')return null;return bosses.map(b=>({id:String(b.id),name:String(b.name)}));}catch(e){return null;}})()", value -> {
            if (isFinishing() || isDestroyed() || board == null || !sameOrigin(Uri.parse(board.getUrl() == null ? "" : board.getUrl()))) return;
            try {
                org.json.JSONArray rows = new org.json.JSONArray(value);
                if (rows.length() == 0 || rows.length() > 256) return;
                java.util.ArrayList<String> ids = new java.util.ArrayList<>();
                java.util.ArrayList<String> labels = new java.util.ArrayList<>();
                android.content.SharedPreferences prefs = getSharedPreferences("boss_alarm_settings", MODE_PRIVATE);
                for (int i = 0; i < rows.length(); i++) {
                    org.json.JSONObject row = rows.getJSONObject(i);
                    String id = row.getString("id"), name = row.getString("name");
                    if (id.isEmpty() || id.length() > 128 || name.length() > 128 || ids.contains(id)) continue;
                    ids.add(id);
                    labels.add(name);
                }
                boolean[] checked = new boolean[ids.size()];
                for (int i = 0; i < ids.size(); i++) checked[i] = prefs.getBoolean("boss_enabled:" + ids.get(i), true);
                new AlertDialog.Builder(this).setTitle("보스별 알림")
                    .setMultiChoiceItems(labels.toArray(new String[0]), checked, (d, i, on) -> checked[i] = on)
                    .setPositiveButton("저장", (d, w) -> {
                        android.content.SharedPreferences.Editor edit = prefs.edit();
                        for (int i = 0; i < ids.size(); i++) edit.putBoolean("boss_enabled:" + ids.get(i), checked[i]);
                        if (edit.commit()) {
                            for (int i = 0; i < ids.size(); i++) {
                                if (!checked[i]) {
                                    String alarmKey = "board:" + ids.get(i);
                                    BossAlarmReceiver.cancel(this, alarmKey);
                                    alarmSnapshot.remove(alarmKey);
                                }
                            }
                            syncBoardAlarms();
                        } else Toast.makeText(this, "설정 저장 실패", Toast.LENGTH_SHORT).show();
                    }).setNegativeButton("취소", null).show();
            } catch (org.json.JSONException | NullPointerException e) {
                Toast.makeText(this, "보스 목록을 불러올 수 없습니다.", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void showAlarmLeadSettings() {
        android.content.SharedPreferences prefs = getSharedPreferences("boss_alarm_settings", MODE_PRIVATE);
        String[] labels = {"30분 전", "10분 전", "5분 전", "1분 전", "정각"};
        int[] minutes = {30, 10, 5, 1, 0};
        int selected = prefs.getInt("lead_minutes", 0);
        int index = 4;
        for (int i = 0; i < minutes.length; i++) if (minutes[i] == selected) index = i;
        final int[] choice = {index};
        new AlertDialog.Builder(this)
            .setTitle("보스 알림 시간")
            .setSingleChoiceItems(labels, index, (dialog, which) -> choice[0] = which)
            .setPositiveButton("저장", (dialog, which) -> {
                boolean saved = prefs.edit().putInt("lead_minutes", minutes[choice[0]]).commit();
                if (saved) syncBoardAlarms();
                Toast.makeText(this, saved ? "알림 시간 저장" : "설정 저장 실패", Toast.LENGTH_SHORT).show();
            })
            .setNegativeButton("취소", null).show();
    }

    private void showAlarmSoundSettings() {
        android.content.SharedPreferences prefs = getSharedPreferences("boss_alarm_settings", MODE_PRIVATE);
        String[] labels = {"무음 · 진동 없음", "소리만", "진동만", "소리 + 진동"};
        int selected = prefs.getInt("channel_mask", 3);
        final int[] choice = {selected >= 0 && selected <= 3 ? selected : 3};
        new AlertDialog.Builder(this)
            .setTitle("보스 알림 소리 및 진동")
            .setSingleChoiceItems(labels, choice[0], (dialog, which) -> choice[0] = which)
            .setPositiveButton("저장", (dialog, which) -> {
                boolean saved = prefs.edit().putInt("channel_mask", choice[0]).commit();
                if (saved) syncBoardAlarms();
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
        if (requestCode == 4101 && grantResults.length > 0 && grantResults[0] == android.content.pm.PackageManager.PERMISSION_GRANTED) {
            alarmSnapshot.clear();
            syncBoardAlarms();
        }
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
        if (board != null) { board.destroy(); board = null; }
        super.onDestroy();
    }
}
