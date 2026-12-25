// Vercel Cron endpoint for the daily reminders (schedule is in vercel.json).
// Vercel sends "Authorization: Bearer <CRON_SECRET>" when CRON_SECRET is set.

import sendRemindersToUsers from '../../jobs/sendReminders.js'

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  try {
    console.log('[Cron Reminders] Starting cron job at', new Date().toISOString())
    const results = await sendRemindersToUsers()
    
    console.log('[Cron Reminders] Job completed:', results)
    
    return res.status(200).json({
      success: true,
      results,
      timestamp: new Date().toISOString(),
    })
  } catch (error) {
    console.error('[Cron Reminders] Error:', error)
    return res.status(500).json({
      success: false,
      error: error.message,
      timestamp: new Date().toISOString(),
    })
  }
}

