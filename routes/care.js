import express from 'express'
import prisma from '../lib/prisma.js'
import { requireAuth, requireAccount } from '../lib/requireAuth.js'
import { findAccount } from '../lib/account.js'

// Viewers may write here: a message of care changes none of the owner's data.
const router = express.Router()

router.use(requireAuth)
router.use(requireAccount)

const KINDS = ['hug', 'water', 'chocolate', 'love', 'letter']
const MAX_LENGTH = 300

/** The owner and viewer this sign-in belongs to. viewerId is null if there is no viewer. */
async function pairFor(req) {
  const account = await findAccount(prisma, req.user)
  if (account.userType === 'OTHER') {
    return { ownerId: account.viewedUserId, viewerId: account.id, isViewer: true, account }
  }
  const viewer = await prisma.user.findFirst({
    where: { userType: 'OTHER', viewedUserId: account.id },
    select: { id: true },
  })
  return { ownerId: account.id, viewerId: viewer?.id ?? null, isViewer: false, account }
}

function firstName(req, account) {
  const stored = account.name && account.name !== 'Viewer' ? account.name : ''
  const name = req.user.firstName || stored || req.user.email.split('@')[0]
  return name.trim().split(' ')[0]
}

/** GET /api/care - the letters between these two, oldest first */
router.get('/', async (req, res) => {
  try {
    const { ownerId, viewerId, isViewer } = await pairFor(req)
    if (!viewerId) return res.json({ connected: false, messages: [] })

    const rows = await prisma.careMessage.findMany({
      where: { ownerId, viewerId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })
    res.json({
      connected: true,
      messages: rows.reverse().map((m) => ({
        id: m.id,
        kind: m.kind,
        text: m.text,
        from: m.senderName,
        createdAt: m.createdAt,
        mine: m.fromViewer === isViewer,
        read: Boolean(m.readAt),
      })),
    })
  } catch (error) {
    console.error('[Care] Get error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** POST /api/care { kind, text } */
router.post('/', async (req, res) => {
  try {
    const kind = req.body.kind
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : ''
    if (!KINDS.includes(kind)) return res.status(400).json({ error: 'Unknown kind of message' })
    if (kind === 'letter' && !text) return res.status(400).json({ error: 'Write something first.' })
    if (text.length > MAX_LENGTH) return res.status(400).json({ error: `A letter can be up to ${MAX_LENGTH} characters.` })

    const { ownerId, viewerId, isViewer, account } = await pairFor(req)
    if (!viewerId) return res.status(409).json({ error: 'No one is connected to this account yet.' })

    await prisma.careMessage.create({
      data: { ownerId, viewerId, fromViewer: isViewer, senderName: firstName(req, account), kind, text },
    })
    res.status(201).json({ success: true })
  } catch (error) {
    console.error('[Care] Send error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** POST /api/care/read - marks what the other person sent as read */
router.post('/read', async (req, res) => {
  try {
    const { ownerId, viewerId, isViewer } = await pairFor(req)
    if (viewerId) {
      await prisma.careMessage.updateMany({
        where: { ownerId, viewerId, fromViewer: !isViewer, readAt: null },
        data: { readAt: new Date() },
      })
    }
    res.json({ success: true })
  } catch (error) {
    console.error('[Care] Read error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
