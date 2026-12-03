import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { prisma } from "@astrology/db";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { consumeWebLoginProof } from "@/lib/web-login-proof";

export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: process.env.NEXTAUTH_SECRET,
  trustHost: true,
  basePath: "/api/auth",
  session: { 
    strategy: "jwt",
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },
  cookies: {
    sessionToken: {
      name: `next-auth.session-token`,
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
        maxAge: 30 * 24 * 60 * 60, // 30 days — makes it a PERSISTENT cookie (not session cookie)
      },
    },
  },
  pages: {
    signIn: "/login",
  },
  providers: [
    Credentials({
      name: "Standard Login",
      credentials: {
        phone: { label: "Phone (For Users)", type: "text" },
        email: { label: "Email (For Staff)", type: "email" },
        password: { label: "Password (For Staff)", type: "password" },
        role: { label: "Role", type: "text" },
        name: { label: "Name", type: "text" },
        loginProof: { label: "Verified OTP proof", type: "text" },
      },
      async authorize(credentials) {
        // --- 1. ADMIN & ASTROLOGER LOGIN (Email + Password) ---
        if (credentials?.email && credentials?.password) {
          const email = credentials.email as string;
          const user = await prisma.user.findUnique({ where: { email } });
          if (!user || (user.role !== "ADMIN" && user.role !== "ASTROLOGER")) return null;
          
          const isValid = await bcrypt.compare(credentials.password as string, user.password);
          if (!isValid) return null;

          return {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
          };
        }

        // A phone number alone is never evidence of a verified OTP.
        if (credentials?.phone) {
          const phone = credentials.phone as string;
          if (!await consumeWebLoginProof(phone, credentials.loginProof)) return null;
          const email = `${phone}@astrowalla.com`; // Translate phone to an internal email
          
          let user = await prisma.user.findUnique({
            where: { email },
          });

          // Auto-create USER on first OTP login
          if (!user) {
            const name = (credentials.name as string) || phone;
            const hashed = await bcrypt.hash(randomBytes(32).toString("hex"), 10);
            
            user = await prisma.user.create({
              data: {
                name,
                email,
                password: hashed,
                role: "USER",
                freeMinutesLeft: 0,
              },
            });
          }

          if (user.role !== "USER") return null;
          return {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
          };
        }

        return null; // Both failed
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = (user as { role?: string }).role;
      }
      return token;
    },
    async session({ session, token }) {
      if (token) {
        (session.user as any).id = token.id as string;
        (session.user as any).role = token.role as string;
      }
      return session;
    },
  },
});
