import { server } from '../../../lib/server'
import { browserApi } from '../../../lib/api'

async function handle(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return browserApi(server(), request, (await context.params).path)
}

export { handle as GET, handle as POST }
