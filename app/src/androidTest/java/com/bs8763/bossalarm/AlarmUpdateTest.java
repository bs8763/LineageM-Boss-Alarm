package com.bs8763.bossalarm;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.job.JobScheduler;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;

public final class AlarmUpdateTest extends Instrumentation {
    private static final String SESSION = "local-instrumentation-session";
    private static final String BOSS_ID = "boss-01";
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
            if ("seed".equals(mode)) {
                require(BossSessionStore.save(context, SESSION), "save encrypted session");
                require(settings.edit().putBoolean("enabled", true).putBoolean("boss_enabled:" + BOSS_ID, false)
                    .putInt("lead_mask", 5).putInt("quiet_start", 60).commit(), "save alarm preferences");
            } else {
                require(SESSION.equals(BossSessionStore.read(context)), "retained encrypted session");
                require(settings.getBoolean("enabled", false), "retained alarm ON");
                require(!settings.getBoolean("boss_enabled:" + BOSS_ID, true), "retained individual boss opt-out");
                require(settings.getInt("lead_mask", -1) == 5 && settings.getInt("quiet_start", -1) == 60,
                    "retained lead time and quiet hours");
                boolean allowed = "allowed".equals(mode);
                require(BossAlarmReceiver.canNotify(context) == allowed, "notification permission");
                Activity board = startActivitySync(new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                waitForIdleSync();
                JobScheduler scheduler = context.getSystemService(JobScheduler.class);
                require((scheduler.getPendingJob(4102) != null) == allowed, "permission-aware periodic sync");
                runOnMainSync(board::finish);
            }
            result.putString("stream", "PASS " + mode + "\n");
            finish(Activity.RESULT_OK, result);
        } catch (Throwable failure) {
            result.putString("stream", "FAIL " + mode + ": " + failure + "\n");
            finish(Activity.RESULT_CANCELED, result);
        }
    }

    private static void require(boolean condition, String check) {
        if (!condition) throw new AssertionError(check);
    }
}
