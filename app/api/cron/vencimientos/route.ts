import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "crypto";
import { createAdminClient } from "@/lib/supabase-admin";
import { expireOrders, notifyManualPayments } from "@/lib/expiration";

export const maxDuration = 60;

const hash = (text: string) => createHash("sha256").update(text).digest();

/** Vercel manda "Authorization: Bearer <CRON_SECRET>". Sin la variable no entra nadie. */
function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("Falta CRON_SECRET en las variables de entorno: el cron de vencimientos no corre");
    return false;
  }
  return timingSafeEqual(hash(request.headers.get("authorization") ?? ""), hash(`Bearer ${secret}`));
}

// Pasada diaria de vencimientos (ver vercel.json)
export async function GET(request: Request) {
  if (!isAuthorized(request)) return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  const supabase = createAdminClient();
  const [expiration, reminder] = await Promise.allSettled([
    expireOrders(supabase, { limit: 200, budgetMs: 40_000 }),
    notifyManualPayments(supabase),
  ]);

  for (const task of [expiration, reminder]) {
    if (task.status === "rejected") console.error("Error en el cron de vencimientos:", task.reason);
  }
  if (expiration.status === "rejected" || reminder.status === "rejected") {
    return NextResponse.json({ error: "La pasada no terminó bien" }, { status: 500 });
  }
  return NextResponse.json(expiration.value);
}
