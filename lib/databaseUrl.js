/**
 * Supabase's transaction pooler (port 6543) hands each query to a different connection, so
 * Prisma must not use named prepared statements there. Without pgbouncer=true requests fail
 * with 'prepared statement "s0" already exists'. Add it even if the variable leaves it out.
 */
export function databaseUrl(raw = process.env.DATABASE_URL) {
  if (!raw) return raw
  try {
    const url = new URL(raw.trim().replace(/^["']|["']$/g, ''))
    if (url.port === '6543') url.searchParams.set('pgbouncer', 'true')
    return url.toString()
  } catch {
    return raw // let Prisma report a malformed address
  }
}
