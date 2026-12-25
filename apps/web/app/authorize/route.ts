import { server } from '../../lib/server'

export const GET = (request: Request) => server().oauth(request)
export const POST = GET
