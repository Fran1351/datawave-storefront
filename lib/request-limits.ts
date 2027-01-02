// Límites por IP, en la memoria de cada instancia del servidor.
//
// Son una ayuda, no una barrera: en Vercel cada instancia tiene su propia memoria
// y la pierde al reiniciarse, y quien cambia de IP empieza de cero. El límite que
// vale para todas las instancias es una regla del firewall de Vercel.
import { createHash, randomBytes, timingSafeEqual } from "crypto";

const MAX_KEYS = 5_000;
const salt = randomBytes(16);

/**
 * Identifica la IP sin guardarla: un hash con una clave al azar que solo existe en
 * esta instancia. No escribirlo en logs ni en la base. Vercel pisa este encabezado,
 * así que ahí el cliente no lo puede falsificar.
 */
export function clientKey(request: Request): string {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "";
  return createHash("sha256").update(salt).update(ip).digest("base64");
}

/** Guarda el valor como el más reciente. Si no entra, olvida el más viejo. */
function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  if (map.size >= MAX_KEYS) map.delete(map.keys().next().value!);
  map.set(key, value);
}

/** Crea un contador de `max` usos por `windowMs`. Devuelve false si se pasó. */
export function createLimiter(max: number, windowMs: number) {
  const uses = new Map<string, number[]>();

  return (key: string): boolean => {
    const now = Date.now();
    const recent = (uses.get(key) ?? []).filter((time) => now - time < windowMs);
    if (recent.length >= max) return false;
    remember(uses, key, [...recent, now]);
    return true;
  };
}

const FREE_FAILURES = 2;
const MAX_BLOCK_MS = 15 * 60_000;
const FORGET_MS = 60 * 60_000;

/**
 * Espera creciente después de cada contraseña equivocada: 2 sin espera y después
 * 2, 4, 8... segundos, hasta 15 minutos. Es por IP: los errores de otra conexión
 * no frenan al dueño. Los intentos hechos durante la espera no la alargan.
 */
export function createLoginGuard() {
  const failures = new Map<string, { count: number; last: number; blockedUntil: number }>();

  return {
    isBlocked: (key: string) => Date.now() < (failures.get(key)?.blockedUntil ?? 0),
    fail(key: string) {
      const now = Date.now();
      const previous = failures.get(key);
      const count = previous && now - previous.last < FORGET_MS ? previous.count + 1 : 1;
      const wait = count > FREE_FAILURES ? Math.min(1_000 * 2 ** (count - FREE_FAILURES), MAX_BLOCK_MS) : 0;
      remember(failures, key, { count, last: now, blockedUntil: now + wait });
    },
    succeed: (key: string) => void failures.delete(key),
  };
}

/** Compara dos textos sin que el tiempo de respuesta revele cuánto coinciden. */
export function safeEqual(a: string, b: string): boolean {
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
}
