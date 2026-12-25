import { verifyToken } from '@clerk/clerk-sdk-node'
import { clerk } from './clerk.js'
import prisma from './prisma.js'
import { findAccount } from './account.js'

/**
 * The only way into a protected route: a Clerk session token whose signature
 * checks out. Never identify a user from the request body or query string.
 */
export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''

  if (!token) {
    return res.status(401).json({ error: 'Missing or invalid authorization header' })
  }

  let claims
  try {
    claims = await verifyToken(token, {
      secretKey: process.env.CLERK_SECRET_KEY,
      jwtKey: process.env.CLERK_JWT_KEY, // optional: verify without calling Clerk
      clockSkewInMs: 10000,
    })
  } catch (error) {
    console.warn('[Auth] Token rejected:', error?.reason || error?.message)
    return res.status(401).json({ error: 'Invalid or expired session' })
  }

  let clerkUser
  try {
    clerkUser = await clerk.users.getUser(claims.sub)
  } catch (error) {
    console.error('[Auth] Clerk user lookup failed:', error?.message)
    return res.status(503).json({ error: 'Could not reach the sign-in service. Please try again.' })
  }

  // Accounts are matched by email in the database, so only a verified one counts.
  const primary = clerkUser.emailAddresses?.find((e) => e.id === clerkUser.primaryEmailAddressId)
    || clerkUser.emailAddresses?.[0]

  if (!primary?.emailAddress || primary.verification?.status !== 'verified') {
    return res.status(403).json({ error: 'Please verify your email address first.' })
  }

  // A new sign-in service instance gives everyone a new id, while the account stays
  // theirs by its verified email. Keep the stored id current.
  try {
    await prisma.user.updateMany({
      where: {
        email: primary.emailAddress.toLowerCase(),
        OR: [{ clerkId: null }, { clerkId: { not: clerkUser.id } }],
      },
      data: { clerkId: clerkUser.id },
    })
  } catch (error) {
    console.error('[Auth] Could not update the stored sign-in id:', error?.message)
  }

  req.user = {
    id: clerkUser.id,
    clerkId: clerkUser.id,
    email: primary.emailAddress,
    firstName: clerkUser.firstName,
    lastName: clerkUser.lastName,
  }
  return next()
}

/**
 * Viewers may read the data shared with them but never change it.
 * Mount after requireAuth.
 */
export async function blockViewerWrites(req, res, next) {
  if (req.method === 'GET') return next()

  try {
    const account = await findAccount(prisma, req.user)
    if (account?.userType === 'OTHER') {
      return res.status(403).json({ error: 'Viewer accounts cannot change this data.' })
    }
    return next()
  } catch (error) {
    console.error('[Auth] Viewer check failed:', error?.message)
    return res.status(500).json({ error: 'Internal server error' })
  }
}

/**
 * Data routes need an account that already exists. Without this, a viewer whose
 * access was removed would quietly be turned into a new owner account.
 * Mount after requireAuth.
 */
export async function requireAccount(req, res, next) {
  try {
    if (!(await findAccount(prisma, req.user))) {
      return res.status(404).json({ error: 'USER_NOT_FOUND' })
    }
    return next()
  } catch (error) {
    console.error('[Auth] Account check failed:', error?.message)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
