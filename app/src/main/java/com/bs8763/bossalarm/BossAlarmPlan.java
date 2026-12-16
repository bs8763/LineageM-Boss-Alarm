package com.bs8763.bossalarm;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.Instant;
import java.util.HashSet;
import java.util.Set;

final class BossAlarmPlan {
    private BossAlarmPlan() {}

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("boss_alarm_settings", Context.MODE_PRIVATE);
    }

    static int readInt(SharedPreferences prefs, String key, int fallback) {
        try { return prefs.getInt(key, fallback); }
        catch (ClassCastException invalid) { return fallback; }
    }

    static boolean readBoolean(SharedPreferences prefs, String key, boolean fallback) {
        try { return prefs.getBoolean(key, fallback); }
        catch (ClassCastException invalid) { return fallback; }
    }

    static int leadMask(SharedPreferences preferences) {
        int migrated = 1 << (BossAlarmTimes.LEAD_MINUTES.length - 1);
        int legacy = readInt(preferences, "lead_minutes", 0);
        for (int index = 0; index < BossAlarmTimes.LEAD_MINUTES.length; index++) {
            if (BossAlarmTimes.LEAD_MINUTES[index] == legacy) migrated = 1 << index;
        }
        return readInt(preferences, "lead_mask", migrated) & 31;
    }

    static int channelMask(SharedPreferences prefs) {
        int mask = readInt(prefs, "channel_mask", 3);
        return mask >= 0 && mask <= 3 ? mask : 3;
    }

    static void reconcile(Context context, JSONArray rows, boolean maintenance) throws JSONException {
        if (!BossAlarmReceiver.enabled(context)) return;
        if (maintenance) {
            BossAlarmReceiver.cancelAll(context);
            return;
        }
        if (rows.length() > 1024) return;
        SharedPreferences prefs = settings(context);
        int mask = channelMask(prefs);
        int leads = leadMask(prefs);
        long now = System.currentTimeMillis();
        Set<String> active = new HashSet<>();
        // Validate the entire snapshot before removing any alarms.
        for (int index = 0; index < rows.length(); index++) {
            JSONObject row = rows.getJSONObject(index);
            row.getString("id");
            row.getString("name");
        }
        for (int index = 0; index < rows.length(); index++) {
            JSONObject row = rows.getJSONObject(index);
            String id = row.getString("id");
            String name = row.getString("name");
            if (id.isEmpty() || id.length() > 128 || name.length() > 128 || row.optBoolean("hidden")
                || !readBoolean(prefs, "boss_enabled:" + id, true)) continue;
            boolean oddHour = row.optBoolean("oddHourNoticeOnly") || "boss-21".equals(id);
            if (oddHour) {
                String key = "board:" + id + ":0";
                active.add(key);
                BossAlarmReceiver.schedule(context, key, id, name, BossAlarmTimes.nextNecromancer(now), mask, 0, true);
                continue;
            }
            long spawn;
            try {
                spawn = Instant.parse(row.getString("time")).toEpochMilli();
            } catch (RuntimeException | JSONException ignored) {
                continue;
            }
            for (int leadIndex = 0; leadIndex < BossAlarmTimes.LEAD_MINUTES.length; leadIndex++) {
                if ((leads & (1 << leadIndex)) == 0) continue;
                int minutes = BossAlarmTimes.LEAD_MINUTES[leadIndex];
                long at = BossAlarmTimes.triggerTime(spawn, minutes);
                if (!BossAlarmTimes.recentOrUpcoming(at, now)) continue;
                String key = "board:" + id + ":" + minutes;
                active.add(key);
                BossAlarmReceiver.schedule(context, key, id, name, at, mask, minutes, false);
            }
        }
        BossAlarmReceiver.cancelMissingBoardAlarms(context, active);
    }
}
