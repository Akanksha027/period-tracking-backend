import express from 'express'
import { clerk } from '../lib/clerk.js'
import prisma from '../lib/prisma.js'
import { ensureRecordedPeriod } from '../lib/recordedPeriod.js'

import { requireAuth as verifyClerkAuth } from '../lib/requireAuth.js'

const router = express.Router()

// All routes require authentication
router.use(verifyClerkAuth)

/**
 * GET /api/user
 * Get current user profile
 */
router.get('/', async (req, res) => {
  try {
    console.log('[User GET] Checking for user:', {
      clerkId: req.user.clerkId,
      email: req.user.email,
    })

    const viewModeHeader = req.headers['x-view-mode']
    const forcedMode = typeof viewModeHeader === 'string' ? viewModeHeader.toUpperCase() : null
    const forceSelf = forcedMode === 'SELF'
    const forceOther = forcedMode === 'OTHER'

    let dbUser = null

    // STEP 1: If the client explicitly asked for SELF, or no mode was provided, fetch SELF first
    if (!forceOther) {
      console.log('[User GET] Looking for SELF user first')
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

      if (dbUser) {
        console.log('[User GET] Found SELF user:', {
          id: dbUser.id,
          email: dbUser.email,
          userType: dbUser.userType,
        })

        if (!dbUser.clerkId) {
          console.log('[User GET] Updating SELF user with Clerk ID:', req.user.clerkId)
          dbUser = await prisma.user.update({
            where: { id: dbUser.id },
            data: {
              clerkId: req.user.clerkId,
            },
            include: {
              settings: true,
            },
          })
        }

        // Return immediately if we were forced SELF or if no explicit OTHER was requested
        if (forceSelf || !forceOther) {
          return res.json({
            message: 'User profile retrieved',
            user: {
              id: dbUser.id,
              email: dbUser.email,
              name: dbUser.name,
              clerkId: dbUser.clerkId,
              userType: 'SELF',
              viewedUserId: dbUser.viewedUserId,
              createdAt: dbUser.createdAt,
              updatedAt: dbUser.updatedAt,
              settings: dbUser.settings,
            },
          })
        }
      }
    }

    // STEP 2: If client asked for OTHER (or SELF not found and no explicit SELF), search viewer records
    if (!dbUser && !forceSelf) {
      dbUser = await prisma.user.findFirst({
        where: {
          clerkId: req.user.clerkId,
          userType: 'OTHER', // Check for OTHER users first by Clerk ID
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

      console.log('[User GET] Found OTHER user by clerkId:', {
        found: !!dbUser,
        id: dbUser?.id,
        email: dbUser?.email,
        viewedUserId: dbUser?.viewedUserId,
      })

      // If no OTHER user found by Clerk ID, check by email (for cases where clerkId wasn't set)
      if (!dbUser && !forceSelf) {
        console.log('[User GET] No OTHER user found by clerkId, checking by email:', req.user.email)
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
        
        console.log('[User GET] Found OTHER user by email:', {
          found: !!dbUser,
          id: dbUser?.id,
          email: dbUser?.email,
          clerkId: dbUser?.clerkId,
          viewedUserId: dbUser?.viewedUserId,
        })
        
        if (dbUser && !dbUser.clerkId) {
          console.log('[User GET] Found OTHER user with NULL clerk_id (cannot update due to unique constraint):', dbUser.id)
        }
      }

      // Additional fallback: If still no OTHER user found, check for OTHER users with NULL clerk_id
      if (!dbUser && !forceSelf) {
        console.log('[User GET] No OTHER user found by email, checking for OTHER users with email pattern matching')

        const otherUsersWithNullClerkId = await prisma.user.findMany({
          where: {
            userType: 'OTHER',
            clerkId: null,
            email: {
              contains: '.viewer.',
            },
            viewedUser: {
              email: req.user.email,
            },
          },
          include: {
            settings: true,
            viewedUser: {
              include: {
                settings: true,
              },
            },
          },
          orderBy: {
            createdAt: 'desc', // Get the most recent one
          },
        })

        console.log('[User GET] Found OTHER users with NULL clerk_id and .viewer. pattern:', otherUsersWithNullClerkId.length)

        if (otherUsersWithNullClerkId.length > 0) {
          dbUser = otherUsersWithNullClerkId[0]
          console.log('[User GET] Using OTHER user (cannot set clerk_id due to unique constraint):', {
            otherUserId: dbUser.id,
            otherUserEmail: dbUser.email,
            currentUserClerkId: req.user.clerkId,
            currentUserEmail: req.user.email,
            viewedUserId: dbUser.viewedUserId,
            viewedUserEmail: dbUser.viewedUser?.email,
          })
        }
      }
    }

    // If no user found at all, DO NOT create one automatically. Return 404.
    if (!dbUser && !forceOther) {
      console.log('[User GET] No user found, returning 404 so frontend handles it (Choose Login Type)')
      return res.status(404).json({
        error: 'USER_NOT_FOUND',
        message: 'User profile does not exist yet. Please select a login type in the app.',
      })
    } else if (!dbUser && forceOther) {
      console.log('[User GET] Forced OTHER mode but no viewer record found');
      return res.status(404).json({
        error: 'VIEWER_NOT_FOUND',
        message: 'Viewer access no longer exists.',
      });
    }

    // If this is an OTHER user, we need to return the viewed user's data
    if (dbUser && dbUser.userType === 'OTHER' && dbUser.viewedUser) {
      console.log('[User GET] Returning OTHER user data for viewed user:', {
        otherUserId: dbUser.id,
        viewedUserId: dbUser.viewedUser.id,
        viewedUserEmail: dbUser.viewedUser.email,
      })
      // Return the OTHER user's info, but the response should indicate
      // that data operations should use viewedUserId
      return res.json({
        message: 'User profile retrieved (viewing for someone else)',
        user: {
          id: dbUser.id, // Keep the OTHER user's ID
          email: dbUser.email,
          name: dbUser.name,
          clerkId: dbUser.clerkId,
          userType: dbUser.userType,
          viewedUserId: dbUser.viewedUserId,
          viewedUser: {
            id: dbUser.viewedUser.id,
            email: dbUser.viewedUser.email,
            name: dbUser.viewedUser.name,
          },
          createdAt: dbUser.createdAt,
          updatedAt: dbUser.updatedAt,
          settings: dbUser.viewedUser.settings, // Return viewed user's settings
        },
      })
    }

    if (forceOther) {
      console.log('[User GET] Forced OTHER mode but viewer record missing viewedUser data');
      return res.status(404).json({
        error: 'VIEWER_NOT_FOUND',
        message: 'Viewer access no longer exists.',
      });
    }

    console.log('[User GET] Returning SELF user data:', {
      userId: dbUser.id,
      email: dbUser.email,
      userType: dbUser.userType,
    })

    res.json({
      message: 'User profile retrieved',
      user: {
        id: dbUser.id,
        email: dbUser.email,
        name: dbUser.name,
        clerkId: dbUser.clerkId,
        userType: dbUser.userType,
        viewedUserId: dbUser.viewedUserId,
        createdAt: dbUser.createdAt,
        updatedAt: dbUser.updatedAt,
        settings: dbUser.settings,
      },
    })
  } catch (error) {
    console.error('[User] Get error:', error)
    res.status(500).json({ error: 'Internal server error', details: error.message })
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

    // If user doesn't exist, create them (similar to PATCH endpoint)
    if (!dbUser) {
      console.log('[User Settings] User not found in GET, creating new user:', req.user.email)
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
      console.log('[User Settings] User created in GET:', dbUser.id)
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
