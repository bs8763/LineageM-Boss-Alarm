package com.bs8763.bossalarm;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** Stores active alarms across process death and restores their registration after reboot. */
public final class BossAlarmReceiver extends BroadcastReceiver {
    private static SharedPreferences pendingAlarms(Context context) {
        return context.getSharedPreferences("boss_pending_alarms", Context.MODE_PRIVATE);
    }

    static boolean enabled(Context context) {
        return BossAlarmPlan.readBoolean(BossAlarmPlan.settings(context), "enabled", false);
    }

    static boolean setEnabled(Context context, boolean enabled) {
        boolean saved = BossAlarmPlan.settings(context).edit().putBoolean("enabled", enabled).commit();
        if (saved && !enabled) cancelAll(context);
        return saved;
    }

    static boolean canNotify(Context context) {
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return false;
        try {
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            return manager != null && manager.areNotificationsEnabled();
        } catch (RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to read notification permission", failure);
            return false;
        }
    }

    static boolean canNotifyChannel(Context context, int mask) {
        if (!canNotify(context)) return false;
        try {
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            if (manager == null) return false;
            android.app.NotificationChannel channel = manager.getNotificationChannel("boss_alarm_" + mask);
            return channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
        } catch (RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to read alarm channel", failure);
            return false;
        }
    }

    static JSONObject nextAlarm(Context context) throws JSONException {
        if (!enabled(context) || !canNotify(context)) return null;
        long now = System.currentTimeMillis();
        JSONObject next = null;
        SharedPreferences settings = BossAlarmPlan.settings(context);
        for (Map.Entry<String, ?> saved : pendingAlarms(context).getAll().entrySet()) {
            JSONObject row = parse(saved.getValue());
            if (row == null) continue;
            long time = row.optLong("at");
            if (time <= now || (next != null && next.optLong("at") <= time)
                || !BossAlarmPlan.readBoolean(settings, "boss_enabled:" + row.optString("bossId"), true)
                || !canNotifyChannel(context, row.optInt("mask", -1)) || quietAt(context, time)
                || token(context, saved.getKey(), null, PendingIntent.FLAG_NO_CREATE) == null) continue;
            next = row;
        }
        return next == null ? null : new JSONObject().put("name", next.optString("name")).put("at", next.optLong("at"));
    }

    static boolean testNotification(Context context) {
        try {
            return postNotification(context, "test-alarm", BossAlarmPlan.channelMask(BossAlarmPlan.settings(context)),
                "보스 알림 테스트", "이 기기의 보스 알림이 표시됩니다.");
        } catch (RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to post test notification", failure);
            return false;
        }
    }

    private static boolean postNotification(Context context, String key, int mask, String title, String text) {
        if (!canNotifyChannel(context, mask)) return false;
        PendingIntent open = PendingIntent.getActivity(context, 0,
            new Intent(context, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(context, "boss_alarm_" + mask)
            .setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(title).setContentText(text)
            .setContentIntent(open).setAutoCancel(true).build();
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return false;
        manager.notify(key, 0, notification);
        return true;
    }

    private static PendingIntent token(Context context, String key, String generation, int flags) {
        Intent intent = new Intent(context, BossAlarmReceiver.class)
            .setData(Uri.parse("bossalarm://local/" + Uri.encode(key)))
            .putExtra("generation", generation);
        return PendingIntent.getBroadcast(context, 0, intent, flags | PendingIntent.FLAG_IMMUTABLE);
    }

    private static JSONObject parse(Object value) {
        if (!(value instanceof String text)) return null;
        try {
            return new JSONObject(text);
        } catch (JSONException invalidOrLegacy) {
            return null;
        }
    }

    static void schedule(Context context, String key, String bossId, String name, long at,
                         int mask, int minutes, boolean oddHour) {
        if (!enabled(context) || !canNotify(context) || at <= System.currentTimeMillis()) return;
        SharedPreferences pending = pendingAlarms(context);
        JSONObject previous = parse(pending.getAll().get(key));
        if (previous != null) {
            long previousTime = previous.optLong("at");
            long now = System.currentTimeMillis();
            if (oddHour && previousTime <= now && previousTime > now - BossAlarmTimes.MAX_DELAY) return;
            if (previousTime == at && previous.optInt("mask") == mask
                    && name.equals(previous.optString("name"))
                    && token(context, key, null, PendingIntent.FLAG_NO_CREATE) != null) return;
        }

        String generation = UUID.randomUUID().toString();
        JSONObject entry = new JSONObject();
        try {
            entry.put("generation", generation).put("bossId", bossId).put("name", name)
                .put("at", at).put("mask", mask).put("minutes", minutes).put("oddHour", oddHour);
        } catch (JSONException invalidAlarm) {
            return;
        }
        if (!pending.edit().putString(key, entry.toString()).commit()) return;
        register(context, key, entry);
    }

    static boolean canScheduleExactly(Context context) {
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        return alarms != null && (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms());
    }

    private static void register(Context context, String key, JSONObject entry) {
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        if (alarms == null) {
            cancel(context, key);
            return;
        }
        long at = entry.optLong("at");
        try {
            PendingIntent alarm = token(context, key, entry.optString("generation"), PendingIntent.FLAG_UPDATE_CURRENT);
            if (canScheduleExactly(context)) {
                try {
                    alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm);
                    return;
                } catch (SecurityException denied) {
                    // Exact-alarm access can be revoked between checking and registration.
                }
            }
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm);
        } catch (RuntimeException failure) {
            cancel(context, key);
            android.util.Log.w("BossAlarm", "Unable to register local alarm", failure);
        }
    }

    static void cancel(Context context, String key) {
        try {
            cancelRegistration(context, key);
        } catch (RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to cancel local alarm", failure);
        }
    }

    private static void cancelRegistration(Context context, String key) {
        pendingAlarms(context).edit().remove(key).commit();
        PendingIntent pending = token(context, key, null, PendingIntent.FLAG_NO_CREATE);
        if (pending != null) {
            AlarmManager alarms = context.getSystemService(AlarmManager.class);
            if (alarms != null) alarms.cancel(pending);
            pending.cancel();
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(key, 0);
    }

    static void cancelMissingBoardAlarms(Context context, Set<String> activeKeys) {
        for (String key : pendingAlarms(context).getAll().keySet()) {
            if (key.startsWith("board:") && !activeKeys.contains(key)) cancel(context, key);
        }
    }

    static void cancelBoss(Context context, String bossId) {
        cancel(context, "board:" + bossId);
        for (int minutes : BossAlarmTimes.LEAD_MINUTES) cancel(context, "board:" + bossId + ":" + minutes);
    }

    static void cancelAll(Context context) {
        for (String key : pendingAlarms(context).getAll().keySet()) cancel(context, key);
        try {
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            if (manager == null) return;
            for (android.service.notification.StatusBarNotification active : manager.getActiveNotifications()) {
                String channel = active.getNotification().getChannelId();
                if (channel != null && channel.startsWith("boss_alarm_")) {
                    manager.cancel(active.getTag(), active.getId());
                }
            }
        } catch (RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to clear delivered alarms", failure);
        }
    }

    static void restore(Context context) {
        if (!enabled(context) || BossSessionStore.read(context) == null) {
            cancelAll(context);
            return;
        }
        if (!canNotify(context)) return;
        long now = System.currentTimeMillis();
        for (Map.Entry<String, ?> saved : pendingAlarms(context).getAll().entrySet()) {
            JSONObject row = parse(saved.getValue());
            if (row == null) {
                cancel(context, saved.getKey());
            } else if (row.optLong("at") > now - BossAlarmTimes.MAX_DELAY) {
                register(context, saved.getKey(), row);
            } else {
                cancel(context, saved.getKey());
                if (row.optBoolean("oddHour")) scheduleNextOddHour(context, saved.getKey(), row, now);
            }
        }
    }

    private static void scheduleNextOddHour(Context context, String key, JSONObject entry, long now) {
        schedule(context, key, entry.optString("bossId"), entry.optString("name"),
            BossAlarmTimes.nextNecromancer(now), entry.optInt("mask"), 0, true);
    }

    // Quiet hours use the device's local clock.
    static boolean quietAt(Context context, long time) {
        SharedPreferences prefs = BossAlarmPlan.settings(context);
        int start = BossAlarmPlan.readInt(prefs, "quiet_start", -1);
        int end = BossAlarmPlan.readInt(prefs, "quiet_end", -1);
        if (start < 0 || start >= 1440 || end < 0 || end >= 1440 || start == end) return false;
        java.util.Calendar clock = java.util.Calendar.getInstance();
        clock.setTimeInMillis(time);
        int minute = clock.get(java.util.Calendar.HOUR_OF_DAY) * 60 + clock.get(java.util.Calendar.MINUTE);
        return start < end ? minute >= start && minute < end : minute >= start || minute < end;
    }

    @Override public void onReceive(Context context, Intent intent) {
        try {
            receive(context, intent);
        } catch (RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to handle local alarm", failure);
        }
    }

    private void receive(Context context, Intent intent) {
        if (Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())
                || Intent.ACTION_TIME_CHANGED.equals(intent.getAction())
                || AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED.equals(intent.getAction())) {
            restore(context);
            BossAlarmSync.updateJobs(context, true);
            return;
        }
        if (!enabled(context) || intent.getData() == null) return;
        String key = intent.getData().getLastPathSegment();
        JSONObject entry = key == null ? null : parse(pendingAlarms(context).getAll().get(key));
        String generation = intent.getStringExtra("generation");
        if (entry == null || generation == null || !generation.equals(entry.optString("generation"))) return;

        long now = System.currentTimeMillis();
        long scheduledAt = entry.optLong("at");
        if (scheduledAt > now) {
            register(context, key, entry);
            return;
        }
        if (!pendingAlarms(context).edit().remove(key).commit()) return;
        String bossId = entry.optString("bossId");
        if (!BossAlarmPlan.readBoolean(BossAlarmPlan.settings(context), "boss_enabled:" + bossId, true)
                || BossSessionStore.read(context) == null) return;
        if (entry.optBoolean("oddHour")) scheduleNextOddHour(context, key, entry, now);
        BossAlarmSync.updateJobs(context, true);
        if (scheduledAt <= 0L || now - scheduledAt >= BossAlarmTimes.MAX_DELAY || !canNotify(context)
                || quietAt(context, scheduledAt) || quietAt(context, now)) return;
        int mask = entry.optInt("mask", -1);
        if (mask < 0 || mask > 3) return;
        int minutes = entry.optInt("minutes");
        String title = entry.optString("name") + (minutes == 0 ? " 출현" : " 출현 " + minutes + "분 전");
        postNotification(context, key, mask, title, "보스 출현 알림");
    }
}
