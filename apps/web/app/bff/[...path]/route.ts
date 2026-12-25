import { server } from '../../../lib/server'
import { browserApi } from '../../../lib/api'

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return browserApi(server(), request, (await context.params).path)
}
