import { NextResponse } from "next/server";
import { MercadoPagoConfig, Preference } from "mercadopago";
import { createAdminClient } from "@/lib/supabase-admin";
import { randomUUID } from "crypto";
import { getResend } from "@/lib/resend";
import { MOCK_PRODUCTS } from "@/app/data/products";
import { quoteShipping } from "@/lib/shipping";
import { escapeHtml } from "@/lib/utils";

const PAYMENT_METHODS = ["mercadopago", "transferencia", "efectivo"];
const MAX_QUANTITY = 100; // por producto

const catalog = new Map(MOCK_PRODUCTS.map((product) => [String(product.id), product]));

const client = new MercadoPagoConfig({
  accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN || "",
});

function formatPrice(amount: number): string {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    maximumFractionDigits: 0,
  }).format(amount);
}

// Devuelve el stock descontado en este checkout. Se usa como mucho una vez
// por pedido: cada camino de error que la llama termina la request.
async function restoreStock(
  supabase: ReturnType<typeof createAdminClient>,
  items: { id: string; quantity: number }[]
) {
  const { error } = await supabase.rpc("restore_stock_for_items", { items });
  if (error) console.error("Error al restaurar stock:", error, items);
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const {
      items: requestedItems,
      customerName,
      customerEmail,
      customerPhone,
      shippingAddress,
      shippingCity,
      shippingProvince,
      shippingZip,
      shippingNotes,
      shippingCost: shownShippingCost = 0,
      paymentMethod = "mercadopago", // "mercadopago" | "transferencia" | "efectivo"
    } = body;

    if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
      return NextResponse.json(
        { error: "No hay items en el carrito para procesar el pago." },
        { status: 400 }
      );
    }

    if (
      !customerName ||
      !customerEmail ||
      typeof customerName !== "string" ||
      typeof customerEmail !== "string"
    ) {
      return NextResponse.json(
        { error: "Faltan los datos del cliente." },
        { status: 400 }
      );
    }

    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      return NextResponse.json({ error: "El medio de pago no es válido." }, { status: 400 });
    }

    // El retiro en local (efectivo) no necesita dirección de envío
    if (paymentMethod !== "efectivo" && (!shippingAddress || !shippingCity)) {
      return NextResponse.json(
        { error: "Faltan los datos de envío." },
        { status: 400 }
      );
    }

    // Del navegador solo tomamos id y cantidad. Nombre y precio salen del
    // catálogo; el precio recibido se usa únicamente para saber qué vio el cliente.
    const quantities = new Map<string, number>();
    let cartChanged = false;

    for (const requested of requestedItems) {
      const product = catalog.get(String(requested?.id));
      if (!product) {
        cartChanged = true;
        continue;
      }

      const id = String(product.id);
      const quantity = (quantities.get(id) ?? 0) + requested.quantity;
      if (!Number.isInteger(requested.quantity) || requested.quantity < 1 || quantity > MAX_QUANTITY) {
        return NextResponse.json(
          { error: `La cantidad de "${product.name}" no es válida. Corregila en tu carrito.` },
          { status: 400 }
        );
      }

      quantities.set(id, quantity);
      if (requested.unit_price !== product.price) cartChanged = true;
    }

    const items = [...quantities].map(([id, quantity]) => {
      const { name, price } = catalog.get(id)!;
      return { id, name, price, quantity };
    });

    // El envío se vuelve a cotizar acá. El retiro en local no tiene costo.
    const shipping =
      paymentMethod === "efectivo" ? null : await quoteShipping(String(shippingZip ?? ""));

    if (paymentMethod !== "efectivo" && !shipping) {
      return NextResponse.json({ error: "Código postal no reconocido." }, { status: 400 });
    }

    const shippingCost = shipping?.cost ?? 0;

    // Nunca cobramos un importe distinto al que vio el cliente: devolvemos los
    // valores vigentes para que la pantalla se actualice y pueda reintentar.
    if (cartChanged || Number(shownShippingCost) !== shippingCost) {
      return NextResponse.json(
        {
          error: cartChanged
            ? "Algunos productos de tu carrito cambiaron de precio o ya no están disponibles. Actualizamos tu carrito: revisá el total y volvé a confirmar."
            : "El costo de envío cambió. Lo actualizamos: revisá el total y volvé a confirmar.",
          code: "TOTAL_CHANGED",
          items: items.map(({ id, name, price }) => ({ id, name, price })),
          shipping,
        },
        { status: 409 }
      );
    }

    const supabase = createAdminClient();
    const orderId = randomUUID();
    const totalAmount =
      items.reduce((acc, item) => acc + item.price * item.quantity, 0) + shippingCost;
    const stockItems = items.map(({ id, quantity }) => ({ id, quantity }));

    // 1. Descontamos el stock ANTES de crear el pedido, todo en una sola
    // transacción atómica (ver supabase-stock-functions.sql). Si algún
    // producto no tiene stock suficiente, no se crea el pedido.
    const { error: stockError } = await supabase.rpc("decrement_stock_for_order", {
      items: stockItems,
    });

    if (stockError) {
      const insufficientMatch = stockError.message?.match(/insufficient_stock:(.+)/);
      if (insufficientMatch) {
        const failedId = insufficientMatch[1];
        const failedItem = items.find((item) => item.id === failedId);
        const productLabel = failedItem?.name || "un producto";
        return NextResponse.json(
          { error: `No hay stock suficiente de "${productLabel}". Ajustá la cantidad en tu carrito.` },
          { status: 409 }
        );
      }

      console.error("Error al descontar stock:", stockError);
      return NextResponse.json(
        { error: "No se pudo verificar el stock. Intentá de nuevo." },
        { status: 500 }
      );
    }

    // 2. Creamos el pedido en estado PENDING
    const { error: orderError } = await supabase.from("Order").insert({
      id: orderId,
      customerEmail,
      customerName,
      customerPhone: customerPhone || null,
      shippingAddress: shippingAddress || null,
      shippingCity: shippingCity || null,
      shippingProvince: shippingProvince || null,
      shippingZip: shippingZip || null,
      shippingNotes: shippingNotes || null,
      paymentMethod,
      totalAmount,
      status: "PENDING",
      updatedAt: new Date().toISOString(),
    });

    if (orderError) {
      console.error("Error al crear el pedido:", orderError);
      // El stock ya se descontó, pero todavía no existen filas de OrderItem
      // (recién las vamos a crear después), así que devolvemos el stock
      // a partir del array de items original, no del pedido.
      await restoreStock(supabase, stockItems);
      return NextResponse.json(
        { error: "No se pudo registrar el pedido." },
        { status: 500 }
      );
    }

    // 3. Creamos los items del pedido
    const orderItems = items.map((item) => ({
      id: randomUUID(),
      orderId,
      productId: item.id,
      quantity: item.quantity,
      price: item.price,
    }));

    const { error: itemsError } = await supabase.from("OrderItem").insert(orderItems);

    if (itemsError) {
      console.error("Error al crear los items del pedido:", itemsError);
      // El stock ya se descontó y el pedido ya se creó, pero OrderItem
      // falló: revertimos el stock a partir del array original (no de
      // OrderItem, que no llegó a crearse) y borramos el pedido huérfano.
      await restoreStock(supabase, stockItems);
      try {
        await supabase.from("Order").delete().eq("id", orderId);
      } catch (deleteError) {
        console.error("Error al borrar el pedido huérfano:", deleteError);
      }
      return NextResponse.json(
        { error: "No se pudieron registrar los productos del pedido." },
        { status: 500 }
      );
    }

    // 4. Si es Mercado Pago, armamos la preferencia con el envío como ítem aparte.
    // Va antes de los mails para no confirmar un pedido que no se puede pagar.
    let preference: { id?: string; init_point?: string } | null = null;

    if (paymentMethod === "mercadopago") {
      const mpItems = items.map((item) => ({
        id: item.id,
        title: item.name,
        quantity: item.quantity,
        unit_price: item.price,
        currency_id: "ARS",
      }));

      if (shipping) {
        mpItems.push({
          id: "envio",
          title: `Envío - ${shipping.zone} (Correo Argentino)`,
          quantity: 1,
          unit_price: shippingCost,
          currency_id: "ARS",
        });
      }

      try {
        preference = await new Preference(client).create({
          body: {
            items: mpItems,
            back_urls: {
              success: `${process.env.NEXT_PUBLIC_SITE_URL}/carrito/success`,
              failure: `${process.env.NEXT_PUBLIC_SITE_URL}/carrito/failure`,
              pending: `${process.env.NEXT_PUBLIC_SITE_URL}/carrito/pending`,
            },
            auto_return: "approved",
            external_reference: orderId,
            notification_url: `${process.env.NEXT_PUBLIC_SITE_URL}/api/webhook/mercadopago`,
          },
        });
        if (!preference.init_point) throw new Error("La preferencia no trajo init_point");
      } catch (preferenceError) {
        console.error("Error al crear la preferencia de Mercado Pago:", preferenceError);
        // Sin link de pago el pedido no se puede pagar. Lo dejamos CANCELLED
        // (así el webhook tampoco vuelve a devolver el stock) y liberamos el stock.
        const { error: cancelError } = await supabase
          .from("Order")
          .update({ status: "CANCELLED", updatedAt: new Date().toISOString() })
          .eq("id", orderId);
        if (cancelError) console.error("Error al cancelar el pedido sin pago:", cancelError);
        await restoreStock(supabase, stockItems);
        return NextResponse.json(
          { error: "No pudimos conectar con Mercado Pago. Intentá de nuevo o elegí otro medio de pago." },
          { status: 502 }
        );
      }
    }

    // 5. Mail de confirmación del pedido recibido (no implica pago aprobado)
    const resend = getResend();
    if (resend) {
      try {
        await resend.emails.send({
          from: "DataWave <onboarding@resend.dev>", // luego migrás a tu dominio
          to: customerEmail,
          subject: "Confirmamos tu pedido en DataWave",
          html: `
            <div style="font-family: sans-serif; background:#09090b; color:#fff; padding:24px; border-radius:16px;">
              <h1 style="color:#22d3ee;">¡Gracias por tu compra, ${escapeHtml(customerName)}!</h1>
              <p>Recibimos tu pedido y en breve vas a poder completar el pago.</p>
              <p style="color:#a1a1aa;">Número de pedido: <strong style="color:#fff;">${orderId}</strong></p>
              ${shippingAddress ? `<p style="color:#a1a1aa;">Dirección de entrega: ${escapeHtml(shippingAddress)}</p>` : ""}
              <p style="margin-top:16px;">
                <a href="${process.env.NEXT_PUBLIC_SITE_URL}/seguimiento" style="color:#22d3ee;">
                  Seguí el estado de tu pedido acá
                </a>
              </p>
            </div>
          `,
        });
      } catch (emailError) {
        // No bloqueamos el checkout si falla el mail
        console.error("Error al enviar el mail de confirmación:", emailError);
      }
    }

    // 5.5. Aviso interno de pedido nuevo
    const adminEmail = process.env.ADMIN_NOTIFICATION_EMAIL;
    if (resend && adminEmail) {
      try {
        const itemsList = items
          .map((item) => `${item.quantity}x ${escapeHtml(item.name)} — ${formatPrice(item.price * item.quantity)}`)
          .join("<br>");

        await resend.emails.send({
          from: "DataWave <onboarding@resend.dev>",
          to: adminEmail,
          subject: `Nuevo pedido de ${customerName} — ${formatPrice(totalAmount)}`,
          html: `
            <div style="font-family: sans-serif; background:#09090b; color:#fff; padding:24px; border-radius:16px;">
              <h1 style="color:#22d3ee;">Nuevo pedido recibido</h1>
              <p style="color:#a1a1aa;">Número de pedido: <strong style="color:#fff;">${orderId}</strong></p>
              <p style="color:#a1a1aa;">Cliente: <strong style="color:#fff;">${escapeHtml(customerName)}</strong> (${escapeHtml(customerEmail)})</p>
              <p style="color:#a1a1aa;">Método de pago: <strong style="color:#fff;">${paymentMethod}</strong></p>
              ${shippingAddress ? `<p style="color:#a1a1aa;">Envío a: ${escapeHtml([shippingAddress, shippingCity, shippingProvince].filter(Boolean).join(", "))}</p>` : ""}
              <hr style="border-color:#27272a; margin:16px 0;">
              <p style="color:#a1a1aa;">${itemsList}</p>
              <p style="margin-top:16px; font-weight:bold;">Total: ${formatPrice(totalAmount)}</p>
              <p style="margin-top:16px;">
                <a href="${process.env.NEXT_PUBLIC_SITE_URL}/admin" style="color:#22d3ee;">
                  Ver en el panel de administración
                </a>
              </p>
            </div>
          `,
        });
      } catch (adminEmailError) {
        console.error("Error al enviar el aviso de pedido nuevo:", adminEmailError);
      }
    }

    // 6. Mercado Pago sigue en su sitio; transferencia y efectivo terminan acá
    return NextResponse.json(
      preference
        ? { id: preference.id, init_point: preference.init_point, orderId }
        : { success: true, orderId, paymentMethod, totalAmount }
    );
  } catch (error: any) {
    console.error("Error inesperado en el checkout:", error);
    return NextResponse.json(
      { error: error.message || "Error interno al procesar el pago" },
      { status: 500 }
    );
  }
}