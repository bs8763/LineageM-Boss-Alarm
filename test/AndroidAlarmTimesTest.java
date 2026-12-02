package com.bs8763.bossalarm;

import java.time.Instant;

public final class AndroidAlarmTimesTest {
    private static long epoch(String iso) {
        return Instant.parse(iso).toEpochMilli();
    }

    private static void check(long expected, long actual) {
        if (expected != actual) throw new AssertionError("Expected " + expected + ", got " + actual);
    }

    public static void main(String[] args) {
        // 22:59 KST gets 23:00, exactly 23:00 skips to the next day's 01:00.
        long eleven = epoch("2026-12-02T14:00:00Z");
        long one = epoch("2026-12-02T16:00:00Z");
        check(eleven, BossAlarmTimes.nextNecromancer(eleven - 60000L));
        check(one, BossAlarmTimes.nextNecromancer(eleven));
        check(one, BossAlarmTimes.nextNecromancer(one - 1));
        check(epoch("2026-12-02T18:00:00Z"), BossAlarmTimes.nextNecromancer(one));

        int[] offsets = {30, 10, 5, 1, 0};
        String[] times = {"13:30", "13:50", "13:55", "13:59", "14:00"};
        for (int i = 0; i < offsets.length; i++) {
            check(offsets[i], BossAlarmTimes.LEAD_MINUTES[i]);
            check(epoch("2026-12-02T" + times[i] + ":00Z"), BossAlarmTimes.triggerTime(eleven, offsets[i]));
        }

        if (!BossAlarmTimes.recentOrUpcoming(eleven, eleven + BossAlarmTimes.MAX_DELAY - 1)
                || BossAlarmTimes.recentOrUpcoming(eleven, eleven + BossAlarmTimes.MAX_DELAY)) {
            throw new AssertionError("An already registered alarm should survive refresh only during the delivery window");
        }
        System.out.println("Android alarm times passed");
    }
}
