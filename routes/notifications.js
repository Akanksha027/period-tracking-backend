import express from 'express'
import { clerk } from '../lib/clerk.js'
import prisma from '../lib/prisma.js'
import { sendNotificationToUser } from '../lib/expoNotifications.js'

import { requireAuth as verifyClerkAuth, requireAccount } from '../lib/requireAuth.js'

const router = express.Router()

router.use(verifyClerkAuth)
router.use(requireAccount)

function parseTimezoneOffset(reqBodyValue, headerValue) {
  if (Number.isFinite(reqBodyValue)) {
    return reqBodyValue
  }
  const parsedHeader = parseInt(headerValue, 10)
  if (Number.isFinite(parsedHeader)) {
    return -parsedHeader
  }
  return 0
}

async function resolveDbUser(clerkId, email) {
  if (!clerkId && !email) {
    return null
  }
  return prisma.user.findFirst({
    where: {
      OR: [
        ...(clerkId ? [{ clerkId }] : []),
        ...(email ? [{ email }] : []),
      ],
    },
  })
}

router.post('/register-token', async (req, res) => {
  try {
    const { expoPushToken, deviceType } = req.body || {}

    if (!expoPushToken || typeof expoPushToken !== 'string') {
      return res.status(400).json({ error: 'expoPushToken is required' })
    }

    const dbUser = await resolveDbUser(req.user?.clerkId, req.user?.email)
    if (!dbUser) {
      return res.status(404).json({ error: 'User record not found' })
    }

    const normalizedMode = dbUser.userType === 'OTHER' ? 'OTHER' : 'SELF'
    const resolvedViewedUserId = normalizedMode === 'OTHER' ? dbUser.viewedUserId : null

    const timezoneOffsetMinutes = parseTimezoneOffset(
      typeof req.body?.timezoneOffsetMinutes === 'number' ? req.body.timezoneOffsetMinutes : null,
      req.headers['x-timezone-offset']
    )

    const pushToken = await prisma.pushToken.upsert({
      where: { expoPushToken },
      update: {
        userId: dbUser.id,
        deviceType: deviceType || 'unknown',
        mode: normalizedMode,
        viewedUserId: resolvedViewedUserId,
        timezoneOffsetMinutes,
        updatedAt: new Date(),
      },
      create: {
        userId: dbUser.id,
        expoPushToken,
        deviceType: deviceType || 'unknown',
        mode: normalizedMode,
        viewedUserId: resolvedViewedUserId,
        timezoneOffsetMinutes,
      },
    })

    return res.json({
      success: true,
      tokenId: pushToken.id,
      mode: pushToken.mode,
      viewedUserId: pushToken.viewedUserId,
      timezoneOffsetMinutes: pushToken.timezoneOffsetMinutes,
    })
  } catch (error) {
    console.error('[Notifications] Failed to register push token:', error)
    return res.status(500).json({ error: 'Failed to register push token', details: error.message })
  }
})

router.delete('/register-token', async (req, res) => {
  try {
    const { expoPushToken } = req.body || {}
    if (!expoPushToken) {
      return res.status(400).json({ error: 'expoPushToken is required' })
    }

    const dbUser = await resolveDbUser(req.user.clerkId, req.user.email)
    if (!dbUser) {
      return res.status(404).json({ error: 'User record not found' })
    }

    await prisma.pushToken.deleteMany({
      where: { expoPushToken, userId: dbUser.id },
    })

    return res.json({ success: true })
  } catch (error) {
    console.error('[Notifications] Failed to unregister push token:', error)
    return res.status(500).json({ error: 'Failed to unregister push token', details: error.message })
  }
})

router.post('/test', async (req, res) => {
  try {
    const dbUser = await resolveDbUser(req.user?.clerkId, req.user?.email)
    if (!dbUser) {
      return res.status(404).json({ error: 'User not found' })
    }

    const sent = await sendNotificationToUser(
      dbUser.id,
      'SELF', // Send to self for testing
      'PERIOD_COUNTDOWN',
      'Test Notification',
      'This is a test notification from the Period Tracker app!',
      { type: 'test' }
    )

    if (sent) {
      return res.json({ success: true, message: 'Test notification sent' })
    } else {
      return res.status(400).json({ error: 'No tokens found or failed to send' })
    }
  } catch (error) {
    console.error('[Notifications] Failed to send test notification:', error)
    return res.status(500).json({ error: 'Failed to send test notification', details: error.message })
  }
})

export default router

