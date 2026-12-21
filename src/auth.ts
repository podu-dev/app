import NextAuth from 'next-auth';
import { authConfig } from '@/lib/auth/config';

declare module 'next-auth' {
  interface Session {
    /** `provider` and `providerAccountId`: the exact account signed in with (src/lib/auth/config.ts). */
    user: { id: number; login: string; provider: string; providerAccountId: string } & import('next-auth').DefaultSession['user'];
  }
}

// Lazy config form: nothing reads the environment until a request arrives, so `next build` needs no secrets.
export const { handlers, auth, signIn, signOut } = NextAuth(() => authConfig());
