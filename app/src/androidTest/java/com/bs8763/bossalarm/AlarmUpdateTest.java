package com.bs8763.bossalarm;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.PendingIntent;
import android.app.NotificationManager;
import android.app.Notification;
import android.webkit.WebView;
import android.content.IntentFilter;
import android.provider.Settings;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import android.app.job.JobScheduler;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.net.Uri;

import org.json.JSONObject;

public final class AlarmUpdateTest extends Instrumentation {
    private static final String SESSION = "local-instrumentation-session";
    private static final String BOSS_ID = "boss-01";
    private static final String ALARM = "board:boss-02:0";
    private String mode;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        mode = arguments.getString("mode", "");
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            Context context = getTargetContext();
            SharedPreferences settings = context.getSharedPreferences("boss_alarm_settings", Context.MODE_PRIVATE);
            SharedPreferences pending = context.getSharedPreferences("boss_pending_alarms", Context.MODE_PRIVATE);
            if ("seed".equals(mode)) {
                require(BossSessionStore.save(context, SESSION), "save encrypted session");
                require(settings.edit().putBoolean("enabled", true).putBoolean("boss_enabled:" + BOSS_ID, false)
                    .putInt("lead_mask", 5).putInt("quiet_start", 60).putInt("quiet_end", 60).commit(), "save alarm preferences");
                JSONObject entry = new JSONObject().put("generation", "update-fixture")
                    .put("bossId", "boss-02").put("name", "테스트")
                    .put("at", System.currentTimeMillis() + 3600000).put("mask", 3);
                require(pending.edit().putString(ALARM, entry.toString()).commit(), "save pending alarm");
            } else if ("server-open-old".equals(mode) || "server-open".equals(mode)) {
                Activity board = launch(context);
                verifyServerOpenScreen(board, "server-open-old".equals(mode));
                runOnMainSync(board::finish);
            } else if ("off".equals(mode)) {
                require(BossAlarmReceiver.setEnabled(context, false), "persist master OFF");
                require(settings.edit().putBoolean("boss_enabled:" + BOSS_ID, true).commit(), "persist individual ON");
            } else if ("rearm".equals(mode)) {
                require(!BossAlarmReceiver.enabled(context), "master OFF retained after process exit");
                require(settings.getBoolean("boss_enabled:" + BOSS_ID, false), "individual ON retained");
                require(BossAlarmReceiver.setEnabled(context, true), "persist master ON");
                require(settings.edit().putBoolean("boss_enabled:" + BOSS_ID, false)
                    .remove("quiet_start").remove("quiet_end").commit(), "persist individual OFF");
                Activity board = launch(context);
                runOnMainSync(() -> BossAlarmReceiver.schedule(context, "background-fixture", "boss-02",
                    "백그라운드 검증", System.currentTimeMillis() + 10000, 3, 0, false));
                require("백그라운드 검증".equals(BossAlarmReceiver.nextAlarm(context).getString("name")), "next scheduled boss");
                runOnMainSync(board::finish);
            } else if ("received".equals(mode)) {
                NotificationManager manager = context.getSystemService(NotificationManager.class);
                require(Arrays.stream(manager.getActiveNotifications()).anyMatch(n ->
                    "background-fixture".equals(n.getTag())
                    && "백그라운드 검증 출현".contentEquals(n.getNotification().extras.getCharSequence(Notification.EXTRA_TITLE))),
                    "scheduled Android notification received in background");
                require(!pending.contains("background-fixture"), "delivered reservation consumed");
            } else {
                require(SESSION.equals(BossSessionStore.read(context)), "retained encrypted session");
                require(settings.getBoolean("enabled", false), "retained alarm ON");
                require(!settings.getBoolean("boss_enabled:" + BOSS_ID, true), "retained individual boss opt-out");
                require(settings.getInt("lead_mask", -1) == 5 && settings.getInt("quiet_start", -1) == 60,
                    "retained lead time and quiet hours");
                boolean allowed = !"denied".equals(mode);
                require(BossAlarmReceiver.canNotify(context) == allowed, "notification permission");
                Activity board = launch(context);
                JobScheduler scheduler = context.getSystemService(JobScheduler.class);
                require((scheduler.getPendingJob(4102) != null) == allowed, "permission-aware periodic sync");
                require(pending.contains(ALARM), "retained pending alarm");
                if (allowed) {
                    Intent trigger = new Intent(context, BossAlarmReceiver.class)
                        .setData(Uri.parse("bossalarm://local/" + Uri.encode(ALARM)));
                    require(PendingIntent.getBroadcast(context, 0, trigger,
                        PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE) != null, "restored pending alarm");
                }
                if ("controls".equals(mode)) verifyControls(context, board);
                runOnMainSync(board::finish);
            }
            result.putString("stream", "PASS " + mode + "\n");
            finish(Activity.RESULT_OK, result);
        } catch (Throwable failure) {
            result.putString("stream", "FAIL " + mode + ": " + failure + "\n");
            finish(Activity.RESULT_CANCELED, result);
        }
    }

    private Activity launch(Context context) {
        Activity board = startActivitySync(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        waitForIdleSync();
        return board;
    }

    private void verifyServerOpenScreen(Activity activity, boolean old) throws Exception {
        android.view.ViewGroup container = activity.findViewById(android.R.id.content);
        WebView board = (WebView) ((android.view.ViewGroup) container.getChildAt(0)).getChildAt(0);
        for (int i = 0; i < 15 && !"true".equals(evaluate(board, "typeof applySession === 'function' && Boolean(nativePort)")); i++) {
            Thread.sleep(400);
        }
        require("true".equals(evaluate(board, """
            (() => {
              applySession({admin:false,persistent:true});
              if (!serverOpenShortcut.hidden || !document.getElementById('admin').hidden) return false;
              applySession({admin:true,persistent:true,serverTime:'2026-12-02T16:00:00Z'});
              document.getElementById('board').hidden = false;
              document.getElementById('login').hidden = true;
              serverOpenPanel.scrollIntoView = () => { window.serverOpenShortcutClicked = true; };
              serverOpenShortcut.click();
              return !serverOpenShortcut.hidden && !document.getElementById('admin').hidden
                && serverOpenPanel === document.getElementById('admin').firstElementChild
                && serverOpenDate.textContent.includes('12월 3일') && window.serverOpenShortcutClicked
                && serverOpenTime.type === 'time' && serverOpenTime.getClientRects().length > 0;
            })()
            """)), "administrator shortcut and automatic KST date");
        if (old) return; // 3.1.4 already has the shortcut.
        require("true".equals(evaluate(board, """
            (() => {
              const due = Date.parse('2026-12-02T16:00:00Z');
              const savedNow = serverNow, savedBosses = bosses;
              try {
                let elapsed = 300000;
                serverNow = () => due + elapsed;
                bosses = [0,1].map(i => ({
                  id:String(i), name:'test'+i, intervalMinutes:60, fixedKstMinutes:[],
                  time:new Date(due+(i?1200000:3600000)).toISOString(),
                  lastAction:i?'schedule':'auto-miss', misses:1
                }));
                render();
                const first = () => document.querySelector('#list h2').textContent;
                if (first() !== 'test0') return false;
                elapsed = 599999;
                render();
                if (first() !== 'test0') return false;
                const card = document.getElementById('list').firstElementChild;
                elapsed = 600000;
                tick();
                return first() === 'test1' && card === document.getElementById('list').lastElementChild;
              } finally {
                bosses = savedBosses;
                serverNow = savedNow;
                render();
              }
            })()
            """)), "auto-miss order survives refresh and moves at ten minutes");
        evaluate(board, """
            (() => {
              key = 'fixture-session';
              syncNativeAlarms = () => { window.serverOpenSynced = true; };
              window.fetch = async (path, options) => {
                if (path === '/api/admin/server-open') {
                  window.appliedTime = JSON.parse(options.body).time;
                  return new Response(JSON.stringify({openTime:'2026-12-03T01:25:00Z',
                    updated:[{id:'boss-01'}],eventId:27}));
                }
                return new Response('[]',{headers:{'X-Boss-Server-Time':'2026-12-03T01:30:00Z'}});
              };
              serverOpenTime.value = '10:25';
              serverOpenForm.requestSubmit();
            })()
            """);
        String applied = "window.appliedTime === '1025' && window.serverOpenSynced === true && serverOpenResult.textContent.includes('기록 #27')";
        for (int i = 0; i < 12 && !"true".equals(evaluate(board, applied)); i++) Thread.sleep(200);
        require("true".equals(evaluate(board, applied)), "app submits HHMM and displays result");
    }

    private void verifyControls(Context context, Activity activity) throws Exception {
        android.view.ViewGroup container = activity.findViewById(android.R.id.content);
        WebView board = (WebView) ((android.view.ViewGroup) container.getChildAt(0)).getChildAt(0);
        String ready = "typeof nativeAlarmStatus !== 'undefined' && Boolean(nativePort)"
            + " && nativeAlarmStatus.textContent.includes('알림 권한 허용')"
            + " && nativeAlarmStatus.textContent.includes('배터리 최적화')"
            + " && nativeNextAlarm.textContent.includes('테스트')";
        for (int i = 0; i < 12 && !"true".equals(evaluate(board, ready)); i++) Thread.sleep(400);
        require("true".equals(evaluate(board, ready)), "WebView shows permission, battery state and next boss");
        checkSettingsButton(board, "알림 권한 설정", Settings.ACTION_APP_NOTIFICATION_SETTINGS);
        checkSettingsButton(board, "배터리 최적화 설정", Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
        evaluate(board, click("테스트 알림"));
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        for (int i = 0; i < 15; i++) {
            if (Arrays.stream(manager.getActiveNotifications()).anyMatch(n -> "test-alarm".equals(n.getTag()))) return;
            Thread.sleep(200);
        }
        throw new AssertionError("immediate test notification");
    }

    private void checkSettingsButton(WebView board, String label, String action) throws Exception {
        ActivityMonitor monitor = addMonitor(new IntentFilter(action), null, true);
        try {
            evaluate(board, click(label));
            for (int i = 0; i < 15 && monitor.getHits() == 0; i++) Thread.sleep(200);
            require(monitor.getHits() > 0, label + " launches the matching system intent");
        } finally {
            removeMonitor(monitor);
        }
    }

    private static String click(String name) {
        return "Array.from(nativeAlarmControls.querySelectorAll('button')).find(b=>b.textContent==="
            + JSONObject.quote(name) + ").click()";
    }

    private String evaluate(WebView board, String script) throws InterruptedException {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        runOnMainSync(() -> board.evaluateJavascript(script, result -> {
            value.set(result);
            latch.countDown();
        }));
        require(latch.await(20, TimeUnit.SECONDS), "WebView response");
        return value.get();
    }

    private static void require(boolean condition, String check) {
        if (!condition) throw new AssertionError(check);
    }
}
