import { server } from '../../../lib/server'
import { webApi } from '../../../lib/api'

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return webApi(
    server(),
    request.headers.get('Authorization'),
    (await context.params).path,
    request.headers.has('X-Poll'),
  )
}
