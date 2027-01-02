import { NextResponse } from "next/server";
import { createSessionToken, COOKIE_NAME } from "@/lib/admin-session";
import { clientKey, createLoginGuard, safeEqual } from "@/lib/request-limits";

const FAILURE_DELAY_MS = 500;
const guard = createLoginGuard();

// Todos los fallos responden igual: así no se sabe si la contraseña estaba mal, si
// hay que esperar o si falta configurar el servidor (eso queda en el log)
async function failure() {
  await new Promise((resolve) => setTimeout(resolve, FAILURE_DELAY_MS));
  return NextResponse.json(
    {
      error:
        "No pudimos ingresar. Revisá la contraseña. Si ya fallaste varias veces, esperá unos minutos antes de volver a probar.",
    },
    { status: 401 }
  );
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const password = typeof body?.password === "string" ? body.password : "";
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!adminPassword) {
      console.error("Falta ADMIN_PASSWORD en las variables de entorno");
      return failure();
    }

    // Desde acá hasta anotar el fallo no hay esperas: una ráfaga de intentos
    // simultáneos no pasa antes de que se cuente el primero
    const key = clientKey(request);
    if (guard.isBlocked(key)) return failure();
    if (!safeEqual(password, adminPassword)) {
      guard.fail(key);
      return failure();
    }
    guard.succeed(key);

    const token = await createSessionToken();
    const response = NextResponse.json({ success: true });

    response.cookies.set(COOKIE_NAME, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 8, // 8 horas
    });

    return response;
  } catch (error) {
    console.error("Error en login de admin:", error);
    return failure();
  }
}
