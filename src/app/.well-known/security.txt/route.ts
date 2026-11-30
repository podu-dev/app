import { SECURITY_TXT } from '@/content/policies/security-txt';

export const dynamic = 'force-static';

export function GET() {
  return new Response(SECURITY_TXT, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
