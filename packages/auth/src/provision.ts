import { database, provision } from './common'

const db = database()
try {
  const { AUTH_REALM, AUTH_USERNAME, AUTH_PASSWORD } = process.env
  console.log(await provision(db, AUTH_REALM!, AUTH_USERNAME!, AUTH_PASSWORD!))
} finally {
  await db.end()
}
