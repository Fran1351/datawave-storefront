import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase-admin";
import { UUID_REGEX } from "@/lib/utils";

// Dice solo si un pedido está pagado, sin ningún dato del pedido. Lo usa la
// página de pago aprobado para saber si puede vaciar el carrito.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (typeof body?.orderId !== "string" || !UUID_REGEX.test(body.orderId)) {
    return NextResponse.json({ error: "Número de pedido inválido." }, { status: 400 });
  }

  const { data, error } = await createAdminClient()
    .from("Order")
    .select("status")
    .eq("id", body.orderId)
    .single();

  if (error && error.code !== "PGRST116") {
    console.error("Error al consultar el estado del pedido:", error);
    return NextResponse.json({ error: "No se pudo consultar el pedido." }, { status: 500 });
  }

  return NextResponse.json({ paid: data?.status === "PAID" || data?.status === "SHIPPED" });
}
