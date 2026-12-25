import express from 'express'
import prisma from '../lib/prisma.js'
import { requireAuth, blockViewerWrites, requireAccount } from '../lib/requireAuth.js'

const router = express.Router()

router.use(requireAuth)
router.use(blockViewerWrites)
router.use(requireAccount)

async function getDbUserId(req) {
  // IMPORTANT: Check for OTHER users first (viewers take precedence)
  let dbUser = await prisma.user.findFirst({
    where: {
      clerkId: req.user.clerkId,
      userType: 'OTHER',
    },
  })

  // If OTHER user found, return the viewedUserId (the SELF user's ID they're viewing)
  if (dbUser && dbUser.userType === 'OTHER' && dbUser.viewedUserId) {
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

  if (!dbUser) {
    dbUser = await prisma.user.create({
      data: {
        email: req.user.email,
        clerkId: req.user.clerkId,
        userType: 'SELF',
      },
    })
  }

  return dbUser.id
}

const MAX_LENGTH = 500

// The app sends the start and end of the day in the user's own time zone.
function dayRange(source) {
  const start = new Date(source.startDate)
  const end = new Date(source.endDate)
  const valid = !Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && end > start
  return valid && end - start <= 26 * 60 * 60 * 1000 ? { gte: start, lte: end } : null
}

/** GET /api/notes?startDate&endDate - the note written for that day */
router.get('/', async (req, res) => {
  try {
    const date = dayRange(req.query)
    if (!date) return res.status(400).json({ error: 'startDate and endDate of one day are required' })

    const userId = await getDbUserId(req)
    const note = await prisma.note.findFirst({ where: { userId, date }, orderBy: { updatedAt: 'desc' } })
    res.json({ success: true, content: note?.content || '' })
  } catch (error) {
    console.error('[Notes] Get error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** PUT /api/notes - replaces that day's note; empty content removes it */
router.put('/', async (req, res) => {
  try {
    const date = dayRange(req.body)
    const content = typeof req.body.content === 'string' ? req.body.content.trim() : null
    if (!date || content === null) return res.status(400).json({ error: 'startDate, endDate and content are required' })
    if (content.length > MAX_LENGTH) return res.status(400).json({ error: `A note can be up to ${MAX_LENGTH} characters.` })

    const userId = await getDbUserId(req)
    await prisma.$transaction([
      prisma.note.deleteMany({ where: { userId, date } }),
      ...(content ? [prisma.note.create({ data: { userId, date: date.gte, content } })] : []),
    ])
    res.json({ success: true, content })
  } catch (error) {
    console.error('[Notes] Save error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
