import prisma from '../lib/prisma.js';
import { sendNotificationToUser } from '../lib/expoNotifications.js';

const MS_PER_DAY = 1000 * 60 * 60 * 24;

function addDaysUTC(date, days) {
  const result = new Date(date.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

export async function processDailyNotifications() {
  console.log('[Process Notifications] Starting job...');
  const results = {
    periodCountdownsSent: 0,
    symptomRemindersSent: 0,
  };

  try {
    const users = await prisma.user.findMany({
      where: {
        userType: 'SELF',
        periods: {
          some: {}, // Has at least one period
        },
      },
      include: {
        settings: true,
        periods: {
          orderBy: { startDate: 'desc' },
          take: 1,
        },
      },
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (const user of users) {
      const lastPeriod = user.periods[0];
      if (!lastPeriod) continue;

      const avgCycleLength = user.settings?.averageCycleLength || 28;
      const lastPeriodStart = new Date(lastPeriod.startDate);
      lastPeriodStart.setHours(0, 0, 0, 0);

      const nextPeriodDate = addDaysUTC(lastPeriodStart, avgCycleLength);
      
      const diffMs = nextPeriodDate.getTime() - today.getTime();
      const daysUntilNextPeriod = Math.floor(diffMs / MS_PER_DAY);

      // 1. Period Countdown logic (< 5 days)
      if (daysUntilNextPeriod > 0 && daysUntilNextPeriod <= 5) {
        // Send to SELF
        await sendNotificationToUser(
          user.id,
          'SELF',
          'PERIOD_COUNTDOWN',
          'Period Approaching',
          `Your period is expected to start in ${daysUntilNextPeriod} days.`,
          { type: 'countdown', days: daysUntilNextPeriod }
        );

        // Send to OTHER (Partners viewing this user)
        const userName = user.name || 'Your partner';
        await sendNotificationToUser(
          user.id,
          'VIEWER',
          'PERIOD_COUNTDOWN',
          `${userName}'s Period Approaching`,
          `${userName}'s period is expected to start in ${daysUntilNextPeriod} days.`,
          { type: 'countdown', days: daysUntilNextPeriod }
        );

        results.periodCountdownsSent++;
      }

      // 2. Symptom Logging Reminder logic
      // Check if they logged a symptom today
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      
      const loggedToday = await prisma.symptom.findFirst({
        where: {
          userId: user.id,
          date: {
            gte: today,
            lt: tomorrow,
          }
        }
      });

      if (!loggedToday) {
        // Only remind if they haven't logged
        await sendNotificationToUser(
          user.id,
          'SELF',
          'SYMPTOM_PROMPT',
          'Daily Check-in',
          'How are you feeling today? Tap to log your symptoms and moods.',
          { type: 'log_prompt' }
        );

        // Send to OTHER (Partner)
        const userName = user.name || 'Your partner';
        await sendNotificationToUser(
          user.id,
          'VIEWER',
          'SYMPTOM_PROMPT',
          'Symptom Log Reminder',
          `${userName} hasn't logged her symptoms today. Maybe gently check in on how she's doing?`,
          { type: 'log_prompt' }
        );

        results.symptomRemindersSent++;
      }
    }

    console.log('[Process Notifications] Completed:', results);
    return results;
  } catch (error) {
    console.error('[Process Notifications] Error:', error);
    throw error;
  }
}
