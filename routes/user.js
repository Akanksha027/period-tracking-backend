import express from 'express'
import { clerk } from '../lib/clerk.js'
import prisma from '../lib/prisma.js'
import { ensureRecordedPeriod } from '../lib/recordedPeriod.js'

import { requireAuth as verifyClerkAuth, blockViewerWrites } from '../lib/requireAuth.js'
import { findAccount } from '../lib/account.js'

const router = express.Router()

// All routes require authentication
router.use(verifyClerkAuth)

/**
 * DELETE /api/user - erase the signed-in account. Declared before the viewer block
 * because a viewer may delete their own account, and only that.
 */
router.delete('/', async (req, res) => {
  try {
    const account = await findAccount(prisma, req.user)
    if (!account) {
      return res.status(404).json({ error: 'USER_NOT_FOUND' })
    }
    // Access codes for the shared account go too, so a removed viewer cannot reuse one.
    const sharedId = account.userType === 'OTHER' ? account.viewedUserId : account.id
    // Records, letters and (for an owner) the viewer are removed by cascade.
    await prisma.$transaction([
      ...(sharedId ? [prisma.otpCode.deleteMany({ where: { userId: sharedId } })] : []),
      prisma.user.delete({ where: { id: account.id } }),
    ])
    res.json({ success: true })
  } catch (error) {
    console.error('[User] Delete account error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.use(blockViewerWrites)

/**
 * GET /api/user
 * Get current user profile
 */
router.get('/', async (req, res) => {
  try {
    // The stored account type decides. The app's x-view-mode header can never turn a
    // viewer into an owner or an owner into a viewer.
    const wantsViewer = String(req.headers['x-view-mode'] || '').toUpperCase() === 'OTHER'
    let account = await findAccount(prisma, req.user, {
      settings: true,
      viewedUser: { include: { settings: true } },
    })
    const isViewer = account?.userType === 'OTHER'

    if ((wantsViewer && !isViewer) || (isViewer && !account.viewedUser)) {
      return res.status(404).json({ error: 'VIEWER_NOT_FOUND', message: 'Viewer access no longer exists.' })
    }
    if (!account) {
      return res.status(404).json({
        error: 'USER_NOT_FOUND',
        message: 'User profile does not exist yet. Please select a login type in the app.',
      })
    }

    if (!isViewer && !account.clerkId) {
      account = await prisma.user.update({
        where: { id: account.id },
        data: { clerkId: req.user.clerkId },
        include: { settings: true },
      })
    }

    return res.json({
      message: isViewer ? 'User profile retrieved (viewing for someone else)' : 'User profile retrieved',
      user: {
        id: account.id,
        email: account.email,
        name: account.name,
        clerkId: account.clerkId,
        userType: isViewer ? 'OTHER' : 'SELF',
        viewedUserId: account.viewedUserId,
        ...(isViewer && {
          viewedUser: {
            id: account.viewedUser.id,
            email: account.viewedUser.email,
            name: account.viewedUser.name,
          },
        }),
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
        settings: isViewer ? account.viewedUser.settings : account.settings,
      },
    })
  } catch (error) {
    console.error('[User] Get error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * GET /api/user/viewer - who can see my cycle (at most one person)
 */
router.get('/viewer', async (req, res) => {
  try {
    const account = await findAccount(prisma, req.user)
    if (!account || account.userType === 'OTHER') {
      return res.status(404).json({ error: 'USER_NOT_FOUND' })
    }
    const viewer = await prisma.user.findFirst({
      where: { userType: 'OTHER', viewedUserId: account.id },
      select: { email: true, name: true, createdAt: true },
    })
    res.json({ success: true, viewer })
  } catch (error) {
    console.error('[User] Get viewer error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * DELETE /api/user/viewer - take that access away. Viewers cannot call this.
 */
router.delete('/viewer', async (req, res) => {
  try {
    const account = await findAccount(prisma, req.user)
    if (!account || account.userType === 'OTHER') {
      return res.status(404).json({ error: 'USER_NOT_FOUND' })
    }
    await prisma.$transaction([
      prisma.user.deleteMany({ where: { userType: 'OTHER', viewedUserId: account.id } }),
      // Any code already sent or verified must not let them back in.
      prisma.otpCode.deleteMany({ where: { userId: account.id } }),
    ])
    res.json({ success: true })
  } catch (error) {
    console.error('[User] Remove viewer error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * PATCH /api/user
 * Update user profile
 */
router.patch('/', async (req, res) => {
  try {
    const { name } = req.body

    // Find user in database by Clerk ID
    let dbUser = await prisma.user.findFirst({
      where: {
        OR: [
          { clerkId: req.user.clerkId },
          { email: req.user.email },
        ],
      },
    })

    // If user doesn't exist, create them
    if (!dbUser) {
      const userName = name || (req.user.firstName || req.user.lastName
        ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim()
        : null)

      dbUser = await prisma.user.create({
        data: {
          email: req.user.email,
          clerkId: req.user.clerkId,
          name: userName,
          userType: 'SELF',
          settings: {
            create: {},
          },
        },
      })
    }

    // Update user
    const updatedUser = await prisma.user.update({
      where: { id: dbUser.id },
      data: {
        ...(name !== undefined && { name }),
      },
      include: {
        settings: true,
      },
    })

    res.json({
      message: 'User profile updated',
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        name: updatedUser.name,
        clerkId: updatedUser.clerkId,
        userType: updatedUser.userType,
        createdAt: updatedUser.createdAt,
        updatedAt: updatedUser.updatedAt,
        settings: updatedUser.settings,
      },
    })
  } catch (error) {
    console.error('[User] Update error:', error)
    res.status(500).json({ error: 'Internal server error', details: error.message })
  }
})

/**
 * GET /api/user/settings
 * Get user settings
 */
router.get('/settings', async (req, res) => {
  try {
    // IMPORTANT: Check for OTHER users first (viewers take precedence)
    let dbUser = await prisma.user.findFirst({
      where: {
        clerkId: req.user.clerkId,
        userType: 'OTHER',
      },
      include: {
        settings: true,
        viewedUser: {
          include: {
            settings: true,
          },
        },
      },
    })
    
    // If no OTHER user found by Clerk ID, check by email
    if (!dbUser) {
      dbUser = await prisma.user.findFirst({
        where: {
          email: req.user.email,
          userType: 'OTHER',
        },
        include: {
          settings: true,
          viewedUser: {
            include: {
              settings: true,
            },
          },
        },
      })
      
      // NOTE: We CANNOT update OTHER users' clerk_id because it would violate unique constraint
      if (dbUser && !dbUser.clerkId) {
        console.log('[User Settings] Found OTHER user with NULL clerk_id (cannot update):', dbUser.id)
      }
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
        include: {
          settings: true,
        },
      })
    }

    if (!dbUser) {
      return res.status(404).json({ error: 'USER_NOT_FOUND' })
    }

    // For OTHER users, use viewed user's settings
    if (dbUser.userType === 'OTHER' && dbUser.viewedUser) {
      // Create settings if they don't exist for viewed user
      if (!dbUser.viewedUser.settings) {
        dbUser.viewedUser.settings = await prisma.userSettings.create({
          data: {
            userId: dbUser.viewedUser.id,
          },
        })
      }
      return res.json({
        success: true,
        settings: dbUser.viewedUser.settings,
      })
    }

    // Create settings if they don't exist
    if (!dbUser.settings) {
      dbUser.settings = await prisma.userSettings.create({
        data: {
          userId: dbUser.id,
        },
      })
    }

    res.json({
      success: true,
      settings: dbUser.settings,
    })
  } catch (error) {
    console.error('[User] Get settings error:', error)
    res.status(500).json({ error: 'Internal server error', details: error.message })
  }
})

/**
 * PATCH /api/user/settings
 * Update user settings (for onboarding)
 */
router.patch('/settings', async (req, res) => {
  try {
    const { birthYear, lastPeriodDate, periodDuration, averagePeriodLength, averageCycleLength } = req.body
    
    // Support both periodDuration and averagePeriodLength (they're the same)
    const finalPeriodDuration = periodDuration !== undefined ? periodDuration : averagePeriodLength

    console.log('[User Settings] Update request:', {
      email: req.user.email,
      clerkId: req.user.clerkId,
      birthYear,
      lastPeriodDate,
      periodDuration,
      averagePeriodLength,
      averageCycleLength,
    })

    // Find user in database
    let dbUser = await prisma.user.findFirst({
      where: {
        OR: [
          { clerkId: req.user.clerkId },
          { email: req.user.email },
        ],
      },
      include: {
        settings: true,
      },
    })

    // If user doesn't exist, create them
    if (!dbUser) {
      console.log('[User Settings] User not found, creating new user:', req.user.email)
      dbUser = await prisma.user.create({
        data: {
          email: req.user.email,
          clerkId: req.user.clerkId,
          name: req.user.firstName || req.user.lastName
            ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim()
            : null,
          userType: 'SELF',
          settings: {
            create: {},
          },
        },
        include: {
          settings: true,
        },
      })
      console.log('[User Settings] User created:', dbUser.id)
    }

    // Ensure settings exist
    let settings = dbUser.settings
    if (!settings) {
      settings = await prisma.userSettings.create({
        data: {
          userId: dbUser.id,
        },
      })
    }

    // Update settings
    const updateData = {}
    if (birthYear !== undefined && birthYear !== null) updateData.birthYear = birthYear
    if (lastPeriodDate !== undefined) {
      updateData.lastPeriodDate = lastPeriodDate ? new Date(lastPeriodDate) : null
    }
    if (finalPeriodDuration !== undefined && finalPeriodDuration !== null) {
      updateData.periodDuration = finalPeriodDuration || 5 // Default 5 days
      updateData.averagePeriodLength = finalPeriodDuration || 5 // Also update alias
    }
    if (averageCycleLength !== undefined && averageCycleLength !== null) {
      updateData.averageCycleLength = averageCycleLength || 28 // Default 28 days
    }

    console.log('[User Settings] Updating with data:', updateData)

    const updatedSettings = await prisma.userSettings.update({
      where: { id: settings.id },
      data: updateData,
    })

    console.log('[User Settings] Settings updated successfully:', updatedSettings.id)

    if (updateData.lastPeriodDate) {
      await ensureRecordedPeriod(
        prisma,
        dbUser.id,
        updateData.lastPeriodDate,
        updatedSettings.periodDuration || updatedSettings.averagePeriodLength || 5
      )
      const latest = await prisma.period.findFirst({ where: { userId: dbUser.id }, orderBy: { startDate: 'desc' } })
      if (latest) {
        updatedSettings.lastPeriodDate = latest.startDate
        await prisma.userSettings.update({ where: { id: settings.id }, data: { lastPeriodDate: latest.startDate } })
      }
    }

    res.json({
      success: true,
      message: 'Settings updated successfully',
      settings: updatedSettings,
    })
  } catch (error) {
    console.error('[User] Update settings error:', error)
    console.error('[User] Error stack:', error.stack)
    res.status(500).json({ 
      error: 'Internal server error', 
      details: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined,
    })
  }
})

export default router
