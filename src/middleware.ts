// ============================================================
// CITY RECEPCIÓN - Middleware de autenticación
// ============================================================
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { canEnterAttendance } from "@/features/attendance/personnel";
import type { Database } from "@/types/database";

const PROTECTED_ROUTES = ["/recepcion", "/admin", "/asistencia"];
const ADMIN_ROUTES = ["/admin"];
// Vercel puede interrumpir el middleware a los 25 s. Reservar margen.
const AUTH_DEADLINE_MS = 12_000;

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function preserveCookies(response: NextResponse) {
    supabaseResponse.cookies.getAll().forEach((cookie) =>
      response.cookies.set(cookie),
    );
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  function unavailable() {
    return preserveCookies(
      new NextResponse(
        "CITY Recepción: no pudimos validar tu sesión por un problema temporal. Vuelve a cargar la página en unos segundos.",
        {
          status: 503,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Retry-After": "5",
          },
        },
      ),
    );
  }

  function redirectTo(pathname: string, configure?: (url: ReturnType<NextRequest["nextUrl"]["clone"]>) => void) {
    const url = request.nextUrl.clone();
    url.pathname = pathname;
    configure?.(url);
    return preserveCookies(NextResponse.redirect(url));
  }

  async function authorize() {
    const pathname = request.nextUrl.pathname;
    const isProtected = PROTECTED_ROUTES.some((route) =>
      pathname.startsWith(route),
    );
    const isAdminRoute = ADMIN_ROUTES.some((route) =>
      pathname.startsWith(route),
    );

    const supabase = createServerClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        global: {
          fetch(input, init) {
            const signals = [controller.signal];
            if (init?.signal) signals.push(init.signal);
            if (input instanceof Request) signals.push(input.signal);
            const signal =
              signals.length > 1 && typeof AbortSignal.any === "function"
                ? AbortSignal.any(signals)
                : controller.signal;
            return fetch(input, { ...init, signal });
          },
        },
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            // No modificar cookies después de responder por timeout.
            if (controller.signal.aborted) return;
            cookiesToSet.forEach(({ name, value }) =>
              request.cookies.set(name, value),
            );
            const previousCookies = supabaseResponse.cookies.getAll();
            supabaseResponse = NextResponse.next({ request });
            previousCookies.forEach((cookie) =>
              supabaseResponse.cookies.set(cookie),
            );
            cookiesToSet.forEach(({ name, value, options }) =>
              supabaseResponse.cookies.set(name, value, options),
            );
            supabaseResponse.headers.set("Cache-Control", "private, no-store");
          },
        },
      },
    );

    // Seguir validando la sesión contra Auth, nunca confiar solo en cookies.
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (controller.signal.aborted) return unavailable();
    if (
      authError &&
      (authError.name === "AuthRetryableFetchError" ||
        authError.status === 0 ||
        (authError.status ?? 0) >= 500)
    ) {
      console.warn("[city-auth] Auth service unavailable");
      return unavailable();
    }

    if (isProtected && !user) {
      return redirectTo("/login", (url) =>
        url.searchParams.set("redirect", pathname),
      );
    }

    // Una sola lectura del rol para toda la petición.
    let role: string | undefined;
    if (user && (isProtected || pathname === "/login")) {
      const profile = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .single();

      if (controller.signal.aborted || profile.error || !profile.data) {
        console.warn("[city-auth] Profile verification unavailable");
        return unavailable();
      }
      role = profile.data.role;
      if (role !== "admin" && role !== "warehouse" && role !== "employee") {
        return unavailable();
      }
      if (role === "employee") {
        const employee = await supabase
          .from("employees")
          .select("active")
          .eq("profile_id", user.id)
          .maybeSingle();

        if (controller.signal.aborted || employee.error) {
          console.warn("[city-auth] Employee verification unavailable");
          return unavailable();
        }
        if (!canEnterAttendance(employee.data)) {
          if (pathname === "/login") return supabaseResponse;
          return redirectTo("/login", (url) => { url.search = ""; });
        }
      }
    }

    if (pathname === "/login" && user) {
      return redirectTo("/");
    }

    if (isAdminRoute && user && role !== "admin") {
      return redirectTo(role === "employee" ? "/asistencia" : "/recepcion");
    }

    if (
      user &&
      ((pathname.startsWith("/recepcion") && role === "employee") ||
        (pathname.startsWith("/asistencia") && role === "warehouse"))
    ) {
      return redirectTo(role === "employee" ? "/asistencia" : "/recepcion",
        (url) => { url.search = ""; });
    }

    return supabaseResponse;
  }

  try {
    const timeout = new Promise<NextResponse>((resolve) => {
      timer = setTimeout(() => {
        console.warn("[city-auth] Middleware authorization deadline exceeded");
        controller.abort();
        resolve(unavailable());
      }, AUTH_DEADLINE_MS);
    });
    return await Promise.race([authorize(), timeout]);
  } catch {
    console.warn("[city-auth] Middleware authorization failed");
    return unavailable();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
