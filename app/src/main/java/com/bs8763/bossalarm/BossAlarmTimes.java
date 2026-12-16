package com.bs8763.bossalarm;

import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;

final class BossAlarmTimes {
    static final int[] LEAD_MINUTES = {30, 10, 5, 1, 0};
    static final long MAX_DELAY = 5 * 60000L;
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");

    private BossAlarmTimes() {}

    static long nextNecromancer(long now) {
        ZonedDateTime next = Instant.ofEpochMilli(now).atZone(KST)
            .truncatedTo(ChronoUnit.HOURS).plusHours(1);
        if (next.getHour() % 2 == 0) next = next.plusHours(1);
        return next.toInstant().toEpochMilli();
    }

    static long triggerTime(long spawn, int minutes) {
        return spawn - minutes * 60000L;
    }

    static boolean recentOrUpcoming(long trigger, long now) {
        return trigger > now - MAX_DELAY && trigger <= now + 366L * 86400000L;
    }
}
