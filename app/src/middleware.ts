import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

const exposedHeaders = 'X-Payment-Required, X-Payment-Response, Payment-Required, Payment-Response'

export function middleware(request: NextRequest) {
  if (request.method === 'OPTIONS') {
    return new NextResponse(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Payment, X-Payment-Required, Payment-Signature',
        'Access-Control-Expose-Headers': exposedHeaders,
        'Access-Control-Max-Age': '86400',
      },
    })
  }

  const response = NextResponse.next()
  response.headers.set('Access-Control-Allow-Origin', '*')
  response.headers.set('Access-Control-Expose-Headers', exposedHeaders)
  return response
}

export const config = {
  matcher: ['/', '/paid/:path*', '/openapi.json', '/llms.txt', '/.well-known/:path*'],
}
