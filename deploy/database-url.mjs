import { isIPv6 } from 'node:net'

const {
  POSTGRES_HOST: host, POSTGRES_PORT: port, POSTGRES_DB: db,
  POSTGRES_USER: user, POSTGRES_PASSWORD: password,
} = process.env

if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) {
  throw new Error('Invalid POSTGRES_PORT')
}
const ipv6 = isIPv6(host)
if (!ipv6 && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(host)) {
  throw new Error('Invalid POSTGRES_HOST')
}
const encode = encodeURIComponent
const address = ipv6 ? `[${host}]` : host
console.log(`postgresql://${encode(user)}:${encode(password)}@${address}:${port}/${encode(db)}`)
