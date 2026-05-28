import express from 'express'
import { clerk } from '../lib/clerk.js'
import prisma from '../lib/prisma.js'
import jwt from 'jsonwebtoken'
import { sendNotificationToUser } from '../lib/expoNotifications.js'

const router = express.Router()

/**
 * Middleware to verify Clerk JWT token (reused from user.js)
 */
async function verifyClerkAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing or invalid authorization header' })
    }

    const token = authHeader.substring(7)

    if (!token) {
      return res.status(401).json({ error: 'Missing token' })
    }

    // Try to decode JWT token to get user ID
    try {
      let decoded = jwt.decode(token, { complete: true })
      let userId = null
      
      if (decoded && decoded.payload && decoded.payload.sub) {
        userId = decoded.payload.sub
      } else {
        decoded = jwt.decode(token)
        if (decoded && decoded.sub) {
          userId = decoded.sub
        }
      }
      
      if (userId) {
        const clerkUser = await clerk.users.getUser(userId)
        req.user = {
          id: clerkUser.id,
          email: clerkUser.emailAddresses[0]?.emailAddress,
          firstName: clerkUser.firstName,
          lastName: clerkUser.lastName,
          clerkId: clerkUser.id,
        }
        return next()
      }
    } catch (tokenError) {
      console.log('[Periods Auth] Token decode failed, trying alternative method')
    }

    // Fallback: Try to get user from request body or query params
    const { clerkId, email } = { ...req.body, ...req.query }

    if (clerkId) {
      try {
        const clerkUser = await clerk.users.getUser(clerkId)
        req.user = {
          id: clerkUser.id,
          email: clerkUser.emailAddresses[0]?.emailAddress,
          firstName: clerkUser.firstName,
          lastName: clerkUser.lastName,
          clerkId: clerkUser.id,
        }
        return next()
      } catch (error) {
        console.error('[Periods Auth] Error getting user by clerkId:', error)
      }
    }

    if (email) {
      try {
        const users = await clerk.users.getUserList({ limit: 500 })
        const userArray = Array.isArray(users) ? users : (users.data || [])
        for (const user of userArray.slice(0, 100)) {
          try {
            const fullUser = await clerk.users.getUser(user.id)
            if (fullUser.emailAddresses?.some(e => e.emailAddress === email)) {
              req.user = {
                id: fullUser.id,
                email: fullUser.emailAddresses[0]?.emailAddress,
                firstName: fullUser.firstName,
                lastName: fullUser.lastName,
                clerkId: fullUser.id,
              }
              return next()
            }
          } catch (userError) {
            continue
          }
        }
      } catch (error) {
        console.error('[Periods Auth] Error finding user by email:', error)
      }
    }

    return res.status(401).json({ 
      error: 'Authentication failed', 
      details: 'Could not verify user identity. Please ensure you are logged in.',
    })
  } catch (error) {
    console.error('[Periods Auth] Error verifying Clerk token:', error)
    return res.status(401).json({ error: 'Authentication failed', details: error.message })
  }
}

// All routes require authentication
router.use(verifyClerkAuth)

/**
 * Helper function to get user's database ID
 */
async function getDbUserId(req) {
  console.log('[Periods] getDbUserId - Looking for user:', {
    clerkId: req.user?.clerkId,
    email: req.user?.email,
  })

  // IMPORTANT: Check for OTHER users first (viewers take precedence)
  // If a user has logged in "for someone else", they should see that data, not their own
  let dbUser = await prisma.user.findFirst({
    where: {
      clerkId: req.user.clerkId,
      userType: 'OTHER', // Check for OTHER users first
    },
  })

  // If OTHER user found, return the viewedUserId (the SELF user's ID they're viewing)
  if (dbUser && dbUser.userType === 'OTHER' && dbUser.viewedUserId) {
    console.log('[Periods] getDbUserId - Found OTHER user, using viewedUserId:', dbUser.viewedUserId)
    return dbUser.viewedUserId
  }

  // If no OTHER user found, check for SELF user
  if (!dbUser) {
    dbUser = await prisma.user.findFirst({
      where: {
        OR: [
          { clerkId: req.user.clerkId },
          { email: req.user.email },
        ],
      },
    })
  }

  console.log('[Periods] getDbUserId - Found user:', dbUser ? { id: dbUser.id, email: dbUser.email, userType: dbUser.userType } : 'Not found')

  if (!dbUser) {
    console.log('[Periods] getDbUserId - Creating new user...')
    const userName = req.user.firstName || req.user.lastName
      ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim()
      : null

    try {
      dbUser = await prisma.user.create({
        data: {
          email: req.user.email,
          clerkId: req.user.clerkId,
          name: userName,
          userType: 'SELF',
        },
      })
      console.log('[Periods] getDbUserId - User created:', { id: dbUser.id, email: dbUser.email })
    } catch (createError) {
      console.error('[Periods] getDbUserId - Error creating user:', createError)
      throw createError
    }
  }

  return dbUser.id
}

/**
 * Helper function to dynamically calculate and update user's cycle averages
 * Requires at least 4 periods (which represents 3 full cycles)
 */
async function recalculateUserAverages(userId) {
  try {
    const periods = await prisma.period.findMany({
      where: { userId },
      orderBy: { startDate: 'asc' }, // Order chronologically to calculate cycle gaps
    })

    // We need at least 4 periods to have 3 complete cycles
    if (periods.length < 4) {
      console.log(`[Periods] Not enough data to recalculate averages for user ${userId}. Found: ${periods.length} periods.`)
      return
    }

    let totalCycleDays = 0
    let cycleCount = 0
    let totalPeriodDays = 0
    let periodCount = 0

    // Calculate cycle lengths (days between consecutive start dates)
    for (let i = 0; i < periods.length - 1; i++) {
      const currentStart = new Date(periods[i].startDate)
      const nextStart = new Date(periods[i+1].startDate)
      
      const diffTime = Math.abs(nextStart - currentStart)
      const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24))
      
      // Filter out unrealistic cycles (e.g., entered by mistake)
      if (diffDays >= 15 && diffDays <= 60) {
        totalCycleDays += diffDays
        cycleCount++
      }
    }

    // Calculate period lengths (days between end date and start date)
    for (const period of periods) {
      if (period.endDate) {
        const start = new Date(period.startDate)
        const end = new Date(period.endDate)
        
        const diffTime = Math.abs(end - start)
        const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1 // +1 because same day = 1 day length
        
        // Filter out unrealistic period lengths
        if (diffDays >= 1 && diffDays <= 15) {
          totalPeriodDays += diffDays
          periodCount++
        }
      }
    }

    const updates = {}
    if (cycleCount >= 3) {
      updates.averageCycleLength = Math.round(totalCycleDays / cycleCount)
    }
    
    if (periodCount >= 3) { // Require at least 3 valid period lengths
      updates.averagePeriodLength = Math.round(totalPeriodDays / periodCount)
      updates.periodDuration = updates.averagePeriodLength
    }

    if (Object.keys(updates).length > 0) {
      console.log(`[Periods] Recalculated averages for user ${userId}:`, updates)
      
      const existingSettings = await prisma.userSettings.findUnique({
        where: { userId }
      })
      
      if (existingSettings) {
        await prisma.userSettings.update({
          where: { userId },
          data: updates
        })
      } else {
        await prisma.userSettings.create({
          data: {
            userId,
            ...updates
          }
        })
      }
    }
  } catch (error) {
    console.error('[Periods] Error recalculating averages:', error)
  }
}

/**
 * GET /api/periods
 * Get all periods for the authenticated user
 */
router.get('/', async (req, res) => {
  try {
    const dbUserId = await getDbUserId(req)

    const periods = await prisma.period.findMany({
      where: { userId: dbUserId },
      orderBy: { startDate: 'desc' },
    })

    res.json({
      success: true,
      periods: periods.map(p => ({
        id: p.id,
        startDate: p.startDate.toISOString(),
        endDate: p.endDate?.toISOString() || null,
        flowLevel: p.flowLevel,
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      })),
    })
  } catch (error) {
    console.error('[Periods] Get error:', error)
    res.status(500).json({ error: 'Internal server error', details: error.message })
  }
})

/**
 * POST /api/periods
 * Create a new period
 */
router.post('/', async (req, res) => {
  try {
    console.log('[Periods] POST /api/periods - Request received')
    console.log('[Periods] Request body:', req.body)
    console.log('[Periods] User from auth:', req.user)

    const { startDate, endDate, flowLevel } = req.body

    if (!startDate) {
      console.log('[Periods] Error: startDate is required')
      return res.status(400).json({ error: 'startDate is required' })
    }

    console.log('[Periods] Getting database user ID...')
    const dbUserId = await getDbUserId(req)
    console.log('[Periods] Database user ID:', dbUserId)

    if (!dbUserId) {
      console.error('[Periods] Error: Could not get database user ID')
      return res.status(500).json({ error: 'Could not identify user in database' })
    }

    // Check if this is the user's first real period being logged
    const existingPeriodsCount = await prisma.period.count({
      where: { userId: dbUserId }
    })

    const userSettings = await prisma.userSettings.findUnique({
      where: { userId: dbUserId },
    })

    const periodLength = userSettings?.periodDuration || userSettings?.averagePeriodLength || 5

    // If they have 0 periods but they have a lastPeriodDate in settings (from onboarding),
    // and that date is BEFORE the new period they are logging, save it as a real period so it doesn't disappear!
    if (existingPeriodsCount === 0 && userSettings?.lastPeriodDate) {
      const oldLastDate = new Date(userSettings.lastPeriodDate)
      const newStartDate = new Date(startDate)
      
      if (oldLastDate < newStartDate) {
        // Calculate end date for the old period
        const oldEndDate = new Date(oldLastDate)
        oldEndDate.setDate(oldEndDate.getDate() + periodLength - 1)
        oldEndDate.setHours(23, 59, 59, 999)
        
        await prisma.period.create({
          data: {
            userId: dbUserId,
            startDate: oldLastDate,
            endDate: oldEndDate,
            flowLevel: 'medium',
          }
        })
        console.log('[Periods] Converted onboarding lastPeriodDate into a real period:', oldLastDate)
      }
    }

    // Get user settings to calculate endDate if not provided
    let calculatedEndDate = endDate ? new Date(endDate) : null
    if (!calculatedEndDate) {
      calculatedEndDate = new Date(startDate)
      calculatedEndDate.setDate(calculatedEndDate.getDate() + periodLength - 1)
      calculatedEndDate.setHours(23, 59, 59, 999)
      console.log('[Periods] Calculated endDate from settings:', {
        periodLength,
        startDate: new Date(startDate).toISOString(),
        endDate: calculatedEndDate.toISOString(),
      })
    }

    console.log('[Periods] Creating period with data:', {
      userId: dbUserId,
      startDate: new Date(startDate).toISOString(),
      endDate: calculatedEndDate.toISOString(),
      flowLevel: flowLevel || null,
    })

    const period = await prisma.period.create({
      data: {
        userId: dbUserId,
        startDate: new Date(startDate),
        endDate: calculatedEndDate,
        flowLevel: flowLevel || null,
      },
    })

    // Update the lastPeriodDate in settings to reflect the most recent period
    const allUserPeriods = await prisma.period.findMany({
      where: { userId: dbUserId },
      orderBy: { startDate: 'desc' },
      take: 1
    })
    
    if (allUserPeriods.length > 0) {
      await prisma.userSettings.update({
        where: { userId: dbUserId },
        data: { lastPeriodDate: allUserPeriods[0].startDate }
      })
    }

    console.log('[Periods] Period created successfully:', {
      id: period.id,
      userId: period.userId,
      startDate: period.startDate.toISOString(),
      endDate: period.endDate?.toISOString() || null,
    })

    // Verify the period was actually saved
    const verifyPeriod = await prisma.period.findUnique({
      where: { id: period.id },
    })
    console.log('[Periods] Verified period in database:', verifyPeriod ? 'Yes' : 'No')

    // Notify the VIEWER if the period starts today
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const periodStartDate = new Date(period.startDate)
    periodStartDate.setHours(0, 0, 0, 0)

    if (periodStartDate.getTime() === today.getTime()) {
      const dbUser = await prisma.user.findUnique({ where: { id: dbUserId } })
      const userName = dbUser?.name || 'Your partner'
      await sendNotificationToUser(
        dbUserId,
        'VIEWER',
        'PERIOD_STARTED',
        `${userName}'s Period Started`,
        `${userName} just logged that her period started today. Send her some love and extra care!`,
        { type: 'period_logged' }
      ).catch(e => console.error('[Periods] Error sending partner notification:', e))
    }

    // Asynchronously recalculate averages (don't block the response)
    recalculateUserAverages(dbUserId).catch(err => console.error(err))

    res.json({
      success: true,
      period: {
        id: period.id,
        startDate: period.startDate.toISOString(),
        endDate: period.endDate?.toISOString() || null,
        flowLevel: period.flowLevel,
        createdAt: period.createdAt.toISOString(),
        updatedAt: period.updatedAt.toISOString(),
      },
    })
  } catch (error) {
    console.error('[Periods] Create error:', error)
    console.error('[Periods] Error stack:', error.stack)
    console.error('[Periods] Error details:', {
      message: error.message,
      code: error.code,
      meta: error.meta,
    })
    res.status(500).json({ 
      error: 'Internal server error', 
      details: error.message,
      code: error.code,
    })
  }
})

/**
 * PATCH /api/periods/:id
 * Update a period
 */
router.patch('/:id', async (req, res) => {
  try {
    const { id } = req.params
    const { startDate, endDate, flowLevel } = req.body

    const dbUserId = await getDbUserId(req)

    // Verify period belongs to user
    const existingPeriod = await prisma.period.findFirst({
      where: {
        id,
        userId: dbUserId,
      },
    })

    if (!existingPeriod) {
      return res.status(404).json({ error: 'Period not found' })
    }

    const updateData = {}
    if (startDate !== undefined) updateData.startDate = new Date(startDate)
    if (endDate !== undefined) updateData.endDate = endDate ? new Date(endDate) : null
    if (flowLevel !== undefined) updateData.flowLevel = flowLevel

    const period = await prisma.period.update({
      where: { id },
      data: updateData,
    })

    // Update the lastPeriodDate in settings to reflect the most recent period
    const allUserPeriods = await prisma.period.findMany({
      where: { userId: dbUserId },
      orderBy: { startDate: 'desc' },
      take: 1
    })
    
    if (allUserPeriods.length > 0) {
      await prisma.userSettings.update({
        where: { userId: dbUserId },
        data: { lastPeriodDate: allUserPeriods[0].startDate }
      })
    }

    // Asynchronously recalculate averages (don't block the response)
    recalculateUserAverages(dbUserId).catch(err => console.error(err))

    res.json({
      success: true,
      period: {
        id: period.id,
        startDate: period.startDate.toISOString(),
        endDate: period.endDate?.toISOString() || null,
        flowLevel: period.flowLevel,
        createdAt: period.createdAt.toISOString(),
        updatedAt: period.updatedAt.toISOString(),
      },
    })
  } catch (error) {
    console.error('[Periods] Update error:', error)
    res.status(500).json({ error: 'Internal server error', details: error.message })
  }
})

/**
 * DELETE /api/periods/:id
 * Delete a period
 */
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params
    const dbUserId = await getDbUserId(req)

    // Verify period belongs to user
    const existingPeriod = await prisma.period.findFirst({
      where: {
        id,
        userId: dbUserId,
      },
    })

    if (!existingPeriod) {
      return res.status(404).json({ error: 'Period not found' })
    }

    await prisma.period.delete({
      where: { id },
    })

    // Update the lastPeriodDate in settings to reflect the most recent period, or null if none
    const allUserPeriods = await prisma.period.findMany({
      where: { userId: dbUserId },
      orderBy: { startDate: 'desc' },
      take: 1
    })
    
    await prisma.userSettings.update({
      where: { userId: dbUserId },
      data: { lastPeriodDate: allUserPeriods.length > 0 ? allUserPeriods[0].startDate : null }
    })

    // Asynchronously recalculate averages (don't block the response)
    recalculateUserAverages(dbUserId).catch(err => console.error(err))

    res.json({
      success: true,
      message: 'Period deleted successfully',
    })
  } catch (error) {
    console.error('[Periods] Delete error:', error)
    res.status(500).json({ error: 'Internal server error', details: error.message })
  }
})

export default router

