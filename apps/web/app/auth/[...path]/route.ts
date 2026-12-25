import { server } from '../../../lib/server'

export const GET = (request: Request) => server().auth.bff(request)
export const POST = GET
