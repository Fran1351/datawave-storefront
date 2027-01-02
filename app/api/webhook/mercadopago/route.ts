import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase-admin";
import { processPayment } from "@/lib/payments";

/**
 * Id del pago, o null si el aviso no es de un pago. Formatos:
 * - Webhook: ?type=payment&data.id=123, con { type, data: { id } } en el body
 * - IPN: ?topic=payment&id=123, con { topic, resource } en el body
 */
async function getPaymentId(request: Request): Promise<string | null> {
  const { searchParams } = new URL(request.url);
  const body = await request.json().catch(() => null);

  const type =
    searchParams.get("type") ?? searchParams.get("topic") ?? body?.type ?? body?.topic ?? "payment";
  if (type !== "payment") return null;

  const id =
    searchParams.get("data.id") ??
    searchParams.get("id") ??
    body?.data?.id ??
    String(body?.resource ?? "").split("/").pop();
  return /^\d+$/.test(String(id)) ? String(id) : null;
}

export async function POST(request: Request) {
  try {
    const paymentId = await getPaymentId(request);
    if (!paymentId) return NextResponse.json({ received: true });

    await processPayment(createAdminClient(), paymentId);
    return NextResponse.json({ received: true });
  } catch (error) {
    // Falla pasajera (Mercado Pago, la base, el mail): con 5xx Mercado Pago
    // vuelve a mandar el aviso, y procesarlo de nuevo no duplica nada
    console.error("Error en el webhook de Mercado Pago:", error);
    return NextResponse.json({ error: "Error temporal" }, { status: 503 });
  }
}
