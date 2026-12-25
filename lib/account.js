/**
 * One sign-in is one account: either SELF (tracks its own cycle) or OTHER (views
 * exactly one SELF account). A SELF account can have only one viewer.
 */
export async function findAccount(db, user, include) {
  return (
    (await db.user.findUnique({ where: { clerkId: user.clerkId }, include })) ||
    (await db.user.findUnique({ where: { email: user.email.toLowerCase() }, include }))
  )
}

/** Why this sign-in may not view selfUser's account, or null if it may. */
export async function viewerAccessError(db, user, selfUser) {
  const account = await findAccount(db, user)

  if (account && account.userType !== 'OTHER') {
    return 'This sign-in is already your own tracking account, so it cannot view someone else.'
  }
  if (account && account.viewedUserId !== selfUser.id) {
    return 'This sign-in is already viewing another account. It can view only one person.'
  }
  const otherViewer = await db.user.findFirst({
    where: { userType: 'OTHER', viewedUserId: selfUser.id, ...(account && { id: { not: account.id } }) },
    select: { id: true },
  })
  return otherViewer ? 'Someone else already has access to this account. Only one person can view it.' : null
}
