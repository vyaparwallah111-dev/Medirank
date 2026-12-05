import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

type CookieToSet = { name: string; value: string; options?: Record<string, unknown> };

export async function middleware(req: NextRequest) {
  let res = NextResponse.next({ request: req });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return res;

  const pathname = req.nextUrl.pathname;
  const protectedPath = pathname.startsWith('/dashboard') || pathname.startsWith('/admin') || pathname.startsWith('/onboarding');

  // Fast check: Check if any Supabase session cookies exist
  const allCookies = req.cookies.getAll();
  const hasAuthCookie = allCookies.some(c => c.name.startsWith('sb-') && c.name.includes('-auth-token'));

  // If visitor has NO auth cookies:
  // - Public auth pages (/login, /signup): No need to query Supabase over edge network, serve page immediately
  // - Protected paths: Instantly redirect to /login without network delay
  if (!hasAuthCookie) {
    if (protectedPath) {
      return NextResponse.redirect(new URL('/login', req.url));
    }
    return res;
  }

  // If auth cookie exists, verify user with a timeout safety to prevent 504 MIDDLEWARE_INVOCATION_TIMEOUT
  try {
    const supabase = createServerClient(url, key, {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll(c: CookieToSet[]) {
          c.forEach(({ name, value }) => req.cookies.set(name, value));
          res = NextResponse.next({ request: req });
          c.forEach(({ name, value, options }) => res.cookies.set(name, value, options as any));
        },
      },
    });

    // 3.5s timeout safety guard against edge network hangs
    const timeoutPromise = new Promise<{ data: { user: null }; error: Error }>((_, reject) =>
      setTimeout(() => reject(new Error('Auth check timeout')), 3500)
    );

    const { data: { user } } = await (Promise.race([
      supabase.auth.getUser(),
      timeoutPromise,
    ]) as Promise<{ data: { user: any }; error: any }>);

    if (!user && protectedPath) {
      return NextResponse.redirect(new URL('/login', req.url));
    }

    let profile: { id?: string; is_admin?: boolean; is_active?: boolean } | null = null;
    if (user && (pathname.startsWith('/admin') || pathname.startsWith('/onboarding') || pathname === '/login' || pathname === '/signup')) {
      const dbPromise = supabase.from('doctors').select('id,is_admin,is_active').eq('auth_user_id', user.id).maybeSingle();
      const dbTimeout = new Promise<{ data: null }>((_, reject) =>
        setTimeout(() => reject(new Error('Profile check timeout')), 3500)
      );
      const result = await (Promise.race([dbPromise, dbTimeout]) as Promise<{ data: any; error: any }>);
      profile = result?.data ?? null;
    }

    if (user && pathname.startsWith('/admin') && profile?.is_admin !== true) {
      return NextResponse.redirect(new URL('/login', req.url));
    }
    if (user && pathname.startsWith('/onboarding') && profile?.id) {
      return NextResponse.redirect(new URL('/dashboard', req.url));
    }
    if (user && (pathname === '/login' || pathname === '/signup')) {
      if (profile?.is_active === false) return res;
      if (profile?.is_admin === true) return NextResponse.redirect(new URL('/admin/dashboard', req.url));
      if (profile?.id) return NextResponse.redirect(new URL('/dashboard', req.url));
      return NextResponse.redirect(new URL('/onboarding', req.url));
    }
  } catch (err) {
    console.error('Middleware auth check error/timeout:', err);
    if (protectedPath) {
      return NextResponse.redirect(new URL('/login', req.url));
    }
    return res;
  }

  return res;
}

export const config = { matcher: ['/dashboard/:path*', '/admin/:path*', '/onboarding', '/login', '/signup'] };
