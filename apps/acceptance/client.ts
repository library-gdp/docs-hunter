import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { provision } from '@hunter/auth'
import { provisionProject } from '@hunter/data'
import {
  UnauthorizedError,
  type OAuthClientProvider,
} from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { expect, type Page } from '@playwright/test'
import { Pool } from 'pg'
import { issuer, web } from './services'

export const project = 'docs-hunter'
const mcp = new URL('/mcp', web)

export async function account(realm: string, grant = true) {
  const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
  const username = crypto.randomUUID()
  const password = crypto.randomUUID()
  try {
    const userId = await provision(db, realm, username, password)
    if (grant) await provisionProject(db, { realm, userId, project, read: true, write: true })
    return { username, password }
  } finally {
    await db.end()
  }
}

export async function authorize(page: Page, user: Awaited<ReturnType<typeof account>>) {
  const listener = createServer((_, res) => res.end('OK'))
  await once(listener.listen(0, '127.0.0.1'), 'listening')
  try {
    const { port } = listener.address() as AddressInfo
    return await register(page, user, 'http://127.0.0.1:' + port + '/callback')
  } finally {
    listener.close()
  }
}

async function register(
  page: Page,
  user: Awaited<ReturnType<typeof account>>,
  redirectUrl: string,
) {
  const state = crypto.randomUUID()
  let client: OAuthClientInformationMixed | undefined
  let token: OAuthTokens | undefined
  let verifier: string
  let redirect: URL
  const authProvider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      redirect_uris: [redirectUrl],
      client_name: 'Acceptance',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
    },
    state: () => state,
    clientInformation: () => client,
    saveClientInformation: (value) => {
      client = value
    },
    tokens: () => token,
    saveTokens: (value) => {
      token = value
    },
    codeVerifier: () => verifier,
    saveCodeVerifier: (value) => {
      verifier = value
    },
    redirectToAuthorization: (url) => {
      redirect = url
    },
  }
  const transport = new StreamableHTTPClientTransport(mcp, { authProvider })
  const sdk = new Client({ name: 'Acceptance', version: '1' })
  await expect(sdk.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError)
  expect(redirect!.origin).toBe(issuer)
  expect(redirect!.searchParams.get('client_id')).toBe(client!.client_id)
  expect(redirect!.searchParams.get('code_challenge_method')).toBe('S256')
  expect(redirect!.searchParams.get('resource')).toBe(mcp.href)

  const invalid = new URL(redirect!)
  invalid.searchParams.set('redirect_uri', redirectUrl + '-unregistered')
  expect((await page.request.get(invalid.href)).status()).toBe(400)

  await page.goto(redirect!.href)
  await expect(page.locator('section')).toContainText('Acceptance')
  await page.getByLabel('사용자 이름').fill(user.username)
  await page.getByLabel('비밀번호').fill(user.password)
  await page.getByRole('button', { name: '로그인 및 승인' }).click()
  await page.waitForURL(redirectUrl + '**', { timeout: 15_000 })
  const query = new URL(page.url()).searchParams
  expect(query.get('state')).toBe(state)
  await transport.finishAuth(query.get('code')!)
  expect(token!.access_token).toMatch(/^[\w-]{43}$/)
  return { Authorization: 'Bearer ' + token!.access_token }
}

export async function connect(headers: Awaited<ReturnType<typeof authorize>>) {
  const client = new Client({ name: 'Acceptance', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(mcp, { requestInit: { headers } }))
  return client
}
