import NextAuth from 'next-auth';
import { authConfig } from '@/lib/auth/config';

declare module 'next-auth' {
  interface Session {
    user: { id: number; login: string; provider: string; providerAccountId: string } & import('next-auth').DefaultSession['user'];
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth(() => authConfig());
