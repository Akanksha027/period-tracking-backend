const DAY_MS = 24 * 60 * 60 * 1000

/**
 * A "last period date" entered in onboarding or the profile is a real period. Save it as
 * one, so logging older months later cannot replace it. Does nothing if a logged period
 * already covers that date.
 */
export async function ensureRecordedPeriod(prisma, userId, date, periodLength = 5) {
  const start = new Date(date)
  const span = Math.max(1, periodLength) * DAY_MS
  const periods = await prisma.period.findMany({ where: { userId }, select: { startDate: true } })
  if (periods.some((p) => Math.abs(p.startDate.getTime() - start.getTime()) < span)) return false

  await prisma.period.create({
    data: { userId, startDate: start, endDate: new Date(start.getTime() + span - 1), flowLevel: 'medium' },
  })
  return true
}
