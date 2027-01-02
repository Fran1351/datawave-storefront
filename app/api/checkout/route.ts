import { after, NextResponse } from "next/server";
import { MercadoPagoConfig, Preference } from "mercadopago";
import { createAdminClient } from "@/lib/supabase-admin";
import { randomInt, randomUUID } from "crypto";
import { CONTACT_EMAIL } from "@/lib/contact";
import { CONSUMER_RIGHTS_HTML, mailLayout, notifyOwner, sendMail } from "@/lib/mail";
import { expireOrders } from "@/lib/expiration";
import { cancelOrder, closeIncomplete, readOrder, type Supabase } from "@/lib/orders";
import { formatDeadline, parseDbDate, paymentDeadline, PAYMENT_WINDOW_MS } from "@/lib/payment-deadline";
import { BANK_ALIAS, BANK_CVU, BANK_HOLDER } from "@/lib/payment-info";
import { MOCK_PRODUCTS } from "@/app/data/products";
import { normalizeZip, quoteShipping } from "@/lib/shipping";
import { MAX_PRODUCTS, purchaseLimitError } from "@/lib/purchase-limits";
import { clientKey, createLimiter } from "@/lib/request-limits";
import { EMAIL_REGEX, escapeHtml, UUID_REGEX } from "@/lib/utils";

const PAYMENT_METHODS = ["mercadopago", "transferencia", "efectivo"];
const EXPIRATION_WAIT_MS = 4_000; // lo máximo que una compra espera a que venzan otras
const COUPON_MARGIN_MS = 10 * 60_000;
const EXPIRATION_EVERY_MS = 60_000;
const INCOMPLETE_AFTER_MS = 2 * 60_000; // más que lo que tarda en registrarse un pedido

// Pedidos sin pagar que puede tener un mismo email. Cada uno reserva stock.
const MAX_UNPAID_PER_HOUR = 5;
const MAX_UNPAID_PER_DAY = 10;
// Por IP es más alto: en redes de celular o de oficina la comparten muchas personas
const allowNewOrder = createLimiter(20, 10 * 60_000);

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

/** Texto del cliente en una sola línea. null si no es texto o es demasiado largo. */
function cleanText(value: unknown, maxLength: number): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= maxLength ? text : null;
}

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

// NEW_ATTEMPT le dice al navegador que el próximo intento va con otro id
function newAttempt(error: string, status: number) {
  return NextResponse.json({ error, code: "NEW_ATTEMPT" }, { status });
}

type StockItem = { id: string; quantity: number };

// Devuelve el stock descontado por esta request, cuando no quedó ningún pedido
async function restoreStock(supabase: Supabase, orderId: string, items: StockItem[]) {
  const { error } = await supabase.rpc("restore_stock_for_items", { items });
  if (!error) return;
  await notifyOwner(
    "no pudimos devolver el stock de una compra que falló",
    [
      `Intento: ${orderId}`,
      ...items.map((item) => `${item.quantity}x ${catalog.get(item.id)?.name}`),
      `Error: ${error.message}`,
    ],
    `stock-sin-devolver-${orderId}`
  );
}

// Borra un pedido que quedó incompleto y recién ahí devuelve el stock: si no se
// pudo borrar, sigue reservándolo y cancelarlo desde el panel lo devolvería otra vez.
// updatedAt identifica la fila de esta request: con el mismo id puede haber otra,
// de un envío duplicado que sí terminó. Devuelve false si no se pudo borrar.
async function discardOrder(supabase: Supabase, orderId: string, updatedAt: string, items: StockItem[]) {
  const { error } = await supabase.from("Order").delete().eq("id", orderId).eq("updatedAt", updatedAt);
  if (!error) {
    await restoreStock(supabase, orderId, items);
    return true;
  }
  await notifyOwner(
    "quedó un pedido incompleto",
    [`Pedido: ${orderId}`, "Falló al registrarse y no pudimos borrarlo. Su stock puede haber quedado reservado."],
    `pedido-incompleto-${orderId}`
  );
  return false;
}

/**
 * Dice si este email ya llegó al tope de pedidos sin pagar. Con `orderId`, si ese
 * pedido recién creado es uno de los que sobran: en una ráfaga simultánea todas las
 * requests pasan el primer control antes de que exista ningún pedido.
 * Si no se puede consultar, la compra sigue.
 */
async function hasTooManyUnpaid(supabase: Supabase, email: string, orderId?: string): Promise<boolean> {
  const now = Date.now();
  const { data, error } = await supabase
    .from("Order")
    .select("id, createdAt")
    .eq("status", "PENDING")
    // Sin distinguir mayúsculas; "_" y "%" son comodines y van escapados
    .ilike("customerEmail", email.replace(/[\\%_]/g, "\\$&"))
    .gte("createdAt", new Date(now - PAYMENT_WINDOW_MS).toISOString())
    .order("createdAt", { ascending: true })
    .order("id", { ascending: true })
    .limit(100);
  if (error) {
    console.error("No se pudo revisar el límite de pedidos:", error);
    return false;
  }

  const position = data.findIndex((row) => row.id === orderId);
  const previous = position < 0 ? data : data.slice(0, position);
  const lastHour = previous.filter((row) => now - parseDbDate(row.createdAt) < 60 * 60_000);
  return previous.length >= MAX_UNPAID_PER_DAY || lastHour.length >= MAX_UNPAID_PER_HOUR;
}

function tooManyOrders() {
  return NextResponse.json(
    {
      error: `Se hicieron varios pedidos sin pagar en poco tiempo. Pagá alguno de los que ya hiciste o volvé a intentar en una hora. Si necesitás ayuda, escribinos a ${CONTACT_EMAIL}.`,
    },
    { status: 429 }
  );
}

let lastExpiration = 0; // en esta instancia

// Libera el stock de los pedidos impagos antes de descontar el de esta compra, como
// mucho una vez por minuto. Si falla o tarda, la compra sigue igual; lo que quedó
// empezado termina después de responder, para no cortarlo a la mitad.
async function expireBeforeCheckout(supabase: Supabase) {
  if (Date.now() - lastExpiration < EXPIRATION_EVERY_MS) return;
  lastExpiration = Date.now();

  const pass = expireOrders(supabase, { limit: 10, budgetMs: EXPIRATION_WAIT_MS }).catch((error) =>
    console.error("Error al vencer pedidos impagos:", error)
  );
  after(() => pass);
  await Promise.race([pass, new Promise((resolve) => setTimeout(resolve, EXPIRATION_WAIT_MS))]);
}

// Fecha como la documenta Mercado Pago, con la diferencia horaria explícita
function mercadoPagoDate(date: number): string {
  return new Date(date - 3 * 60 * 60_000).toISOString().replace("Z", "-03:00");
}

/**
 * Busca un pedido ya creado con el mismo id de intento (doble envío, o
 * reintento porque se perdió la respuesta).
 * - null: no existe. "busy": se está creando.
 * - "other": es de otra compra, se canceló o venció. No se informa nada de él.
 * - "pending" / "paid": es exactamente esta compra. `deadline` es hasta cuándo se puede pagar.
 */
async function findAttempt(
  supabase: Supabase,
  order: Record<string, unknown> & { id: string },
  items: { id: string; price: number; quantity: number }[]
): Promise<{ attempt: null | "busy" | "other" | "pending" | "paid"; deadline?: number }> {
  const { data, error } = await supabase.from("Order").select("*").eq("id", order.id).single();
  if (error?.code === "PGRST116") return { attempt: null };
  if (error) throw new Error(`No se pudo buscar el pedido: ${error.message}`);

  const sameOrder = Object.keys(order).every((key) => String(data[key] ?? "") === String(order[key] ?? ""));
  const deadline = paymentDeadline(data);
  if (!sameOrder || data.status === "CANCELLED" || (data.status === "PENDING" && deadline <= Date.now())) {
    return { attempt: "other" };
  }

  const { data: rows, error: rowsError } = await supabase
    .from("OrderItem")
    .select("productId, quantity, price")
    .eq("orderId", order.id);
  if (rowsError) throw new Error(`No se pudieron leer los items: ${rowsError.message}`);
  if (rows.length === 0) {
    const abandoned = Date.now() - parseDbDate(data.updatedAt) > INCOMPLETE_AFTER_MS;
    if (data.status !== "PENDING" || !abandoned) return { attempt: "busy" };
    // El proceso que lo estaba creando murió: lo cerramos para no trabar la compra
    await closeIncomplete(supabase, data);
    return { attempt: "other" };
  }

  const sameItems =
    rows.length === items.length &&
    items.every((item) =>
      rows.some(
        (row) =>
          String(row.productId) === item.id && row.quantity === item.quantity && Number(row.price) === item.price
      )
    );
  if (!sameItems) return { attempt: "other" };
  return { attempt: data.status === "PENDING" ? "pending" : "paid", deadline: deadline || undefined };
}

// Igual que findAttempt, pero le da tiempo a la otra request a terminar
async function waitForAttempt(...args: Parameters<typeof findAttempt>) {
  let found = await findAttempt(...args);
  // Si no aparece enseguida es que no había otra; si se está creando, esperamos más
  for (let i = 0; (found.attempt === null && i < 3) || (found.attempt === "busy" && i < 10); i++) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    found = await findAttempt(...args);
  }
  return found;
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return badRequest("El pedido no es válido.");

    const {
      items: requestedItems,
      shippingCost: shownShippingCost = 0,
      paymentMethod = "mercadopago", // "mercadopago" | "transferencia" | "efectivo"
    } = body;

    if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
      return badRequest("No hay items en el carrito para procesar el pago.");
    }
    if (requestedItems.length > MAX_PRODUCTS) {
      return badRequest(`Podés llevar hasta ${MAX_PRODUCTS} productos distintos por compra. Sacá algunos de tu carrito.`);
    }
    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      return badRequest("El medio de pago no es válido.");
    }
    if (body.orderId !== undefined && !(typeof body.orderId === "string" && UUID_REGEX.test(body.orderId))) {
      return badRequest("El pedido no es válido.");
    }

    const customerName = cleanText(body.customerName, 100);
    const customerEmail = cleanText(body.customerEmail, 254);
    const customerPhone = cleanText(body.customerPhone, 50);
    const shippingNotes = cleanText(body.shippingNotes, 500);

    if (!customerName) return badRequest("Ingresá tu nombre (hasta 100 caracteres).");
    if (!customerEmail || !EMAIL_REGEX.test(customerEmail)) {
      return badRequest("Ingresá un email válido.");
    }
    if (customerPhone === null || shippingNotes === null) {
      return badRequest("El teléfono o las notas son demasiado largos.");
    }

    // El retiro en local (efectivo) no lleva dirección de envío
    const isPickup = paymentMethod === "efectivo";
    const shippingAddress = isPickup ? null : cleanText(body.shippingAddress, 200);
    const shippingCity = isPickup ? null : cleanText(body.shippingCity, 100);
    const shippingProvince = isPickup ? null : cleanText(body.shippingProvince, 100);
    const shippingZip = isPickup ? null : normalizeZip(String(body.shippingZip ?? ""));

    if (!isPickup) {
      if (!shippingAddress || !shippingCity || !shippingProvince) {
        return badRequest("Revisá la dirección, la ciudad y la provincia del envío.");
      }
      if (!shippingZip) return badRequest("Código postal no reconocido.");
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
      if (!Number.isInteger(requested.quantity) || requested.quantity < 1) {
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
    const limitError = purchaseLimitError(items);
    if (limitError) return badRequest(limitError);

    // El envío se vuelve a cotizar acá. El retiro en local no tiene costo.
    const shipping = shippingZip ? await quoteShipping(shippingZip) : null;
    if (!isPickup && !shipping) return badRequest("Código postal no reconocido.");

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
    const totalAmount =
      items.reduce((acc, item) => acc + item.price * item.quantity, 0) + shippingCost;
    const stockItems = items.map(({ id, quantity }) => ({ id, quantity }));

    // El id lo genera el navegador, uno por intento de compra: si la misma
    // compra llega dos veces, el segundo insert choca y no se duplica el pedido
    const orderId: string = body.orderId ?? randomUUID();
    const order = {
      id: orderId,
      customerEmail,
      customerName,
      customerPhone: customerPhone || null,
      shippingAddress,
      shippingCity,
      shippingProvince,
      shippingZip,
      shippingNotes: shippingNotes || null,
      paymentMethod,
      totalAmount,
    };

    await expireBeforeCheckout(supabase);

    let { attempt, deadline = Date.now() + PAYMENT_WINDOW_MS } = body.orderId
      ? await findAttempt(supabase, order, items)
      : { attempt: null };
    let created = false;

    if (attempt === null) {
      // Solo para pedidos nuevos: reintentar uno que ya existe no cuenta
      if (!allowNewOrder(clientKey(request)) || (await hasTooManyUnpaid(supabase, customerEmail))) {
        return tooManyOrders();
      }

      // 1. Descontamos el stock ANTES de crear el pedido, todo en una sola
      // transacción atómica (ver supabase-stock-functions.sql). Si algún
      // producto no tiene stock suficiente, no se crea el pedido.
      const { error: stockError } = await supabase.rpc("decrement_stock_for_order", {
        items: stockItems,
      });

      if (stockError) {
        const failedId = stockError.message?.match(/insufficient_stock:(.+)/)?.[1];
        if (!failedId) {
          console.error("Error al descontar stock:", stockError);
          if (!stockError.code) {
            await notifyOwner(
              "una compra se cortó al descontar stock",
              [
                `Intento: ${orderId}`,
                ...items.map((item) => `${item.quantity}x ${item.name}`),
                "No se creó el pedido, pero no sabemos si el stock llegó a descontarse. Revisalo.",
              ],
              `stock-cortado-${orderId}`
            );
          }
          return NextResponse.json(
            { error: "No se pudo verificar el stock. Intentá de nuevo." },
            { status: 500 }
          );
        }

        // Las últimas unidades pueden haberse ido en un doble envío de esta misma compra
        if (body.orderId) ({ attempt, deadline = deadline } = await waitForAttempt(supabase, order, items));
        if (attempt === null) {
          const failedItem = items.find((item) => item.id === failedId);
          return NextResponse.json(
            {
              error: `No hay stock suficiente de "${failedItem?.name || "un producto"}". Ajustá la cantidad en tu carrito.`,
            },
            { status: 409 }
          );
        }
      }
    }

    if (attempt === null) {
      // 2. Creamos el pedido en estado PENDING
      // Hasta 10 segundos antes, al azar: dos envíos duplicados que llegan en el mismo
      // milisegundo no comparten fecha, y discardOrder no borra el pedido del otro
      const createdAt = Date.now();
      const updatedAt = new Date(createdAt - randomInt(10_000)).toISOString();
      const { error: orderError } = await supabase
        .from("Order")
        .insert({ ...order, status: "PENDING", createdAt: new Date(createdAt).toISOString(), updatedAt });

      if (orderError?.code === "23505") {
        // Otra request con el mismo id ganó la carrera: devolvemos lo que
        // descontó esta y seguimos con el pedido que ya existe
        await restoreStock(supabase, orderId, stockItems);
        ({ attempt, deadline = deadline } = await waitForAttempt(supabase, order, items));
      } else if (orderError) {
        console.error("Error al crear el pedido:", orderError);
        const error = "No se pudo registrar el pedido. Intentá de nuevo.";
        // Con código, la base lo rechazó y esta request no creó nada. Sin código
        // se cortó y pudo haberlo creado: hay que borrarlo.
        if (orderError.code) await restoreStock(supabase, orderId, stockItems);
        else if (!(await discardOrder(supabase, orderId, updatedAt, stockItems))) return newAttempt(error, 500);
        // Mismo id en el próximo intento: si otra request creó el pedido, lo encuentra
        return NextResponse.json({ error }, { status: 500 });
      } else if (await hasTooManyUnpaid(supabase, customerEmail, orderId)) {
        await discardOrder(supabase, orderId, updatedAt, stockItems);
        return tooManyOrders();
      } else {
        // 3. Creamos los items del pedido
        const { error: itemsError } = await supabase.from("OrderItem").insert(
          items.map((item) => ({
            id: randomUUID(),
            orderId,
            productId: item.id,
            quantity: item.quantity,
            price: item.price,
          }))
        );

        if (itemsError) {
          console.error("Error al crear los items del pedido:", itemsError);
          await discardOrder(supabase, orderId, updatedAt, stockItems);
          return newAttempt("No se pudieron registrar los productos del pedido. Intentá de nuevo.", 500);
        }
        attempt = "pending";
        created = true;
        deadline = createdAt + PAYMENT_WINDOW_MS;
      }
    }

    if (attempt === "other") {
      return newAttempt("Este intento de compra ya no es válido. Volvé a confirmar el pedido.", 409);
    }
    if (attempt === "busy" || attempt === null) {
      return NextResponse.json(
        { error: "Tu pedido se está procesando. Esperá unos segundos y volvé a confirmar." },
        { status: 503 }
      );
    }
    if (attempt === "paid" && paymentMethod === "mercadopago") {
      // Ya lo pagó: a la página de pago aprobado, que además vacía el carrito
      return NextResponse.json({ orderId, init_point: `/carrito/success?external_reference=${orderId}` });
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

      // Mercado Pago documenta un mínimo de 1 día para los cupones, contado desde que
      // se emiten: en un pedido nuevo les damos unos minutos más que al link
      const couponDeadline = created ? Date.now() + PAYMENT_WINDOW_MS + COUPON_MARGIN_MS : deadline;

      const createPreference = (offlinePayments: boolean) =>
        new Preference(client).create({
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
            // El link vence junto con el pedido. El margen es por si los relojes difieren
            expires: true,
            expiration_date_from: mercadoPagoDate(Date.now() - 5 * 60_000),
            expiration_date_to: mercadoPagoDate(deadline),
            // Y también los cupones para pagar en efectivo
            ...(offlinePayments
              ? { date_of_expiration: mercadoPagoDate(couponDeadline) }
              : { payment_methods: { excluded_payment_types: [{ id: "ticket" }] } }),
          },
        });

      try {
        preference = await createPreference(true).catch((error) => {
          // A un pedido que ya existía le queda menos de 1 día: si lo rechaza por
          // eso, seguimos sin cupones
          if (error?.status !== 400) throw error;
          console.error("Mercado Pago rechazó la preferencia con cupones:", error);
          return createPreference(false);
        });
        if (!preference.init_point) throw new Error("La preferencia no trajo init_point");
      } catch (preferenceError) {
        console.error("Error al crear la preferencia de Mercado Pago:", preferenceError);
        const error = "No pudimos conectar con Mercado Pago. Intentá de nuevo o elegí otro medio de pago.";

        // Si el pedido ya existía puede tener un link de pago anterior: no lo
        // tocamos, y el próximo intento sigue con el mismo
        if (!created) return NextResponse.json({ error }, { status: 502 });

        // Sin link de pago el pedido no se puede pagar: lo cancelamos, que
        // además devuelve el stock
        const cancelled = await readOrder(supabase, orderId)
          .then(({ order: row }) => row && cancelOrder(supabase, row, null))
          .catch((cancelError) => {
            console.error("Error al cancelar el pedido sin pago:", cancelError);
            return "rejected";
          });
        if (cancelled === "rejected") {
          await notifyOwner(
            "quedó pendiente un pedido que no se puede pagar",
            [`Pedido: ${orderId}`, "Falló Mercado Pago y no pudimos cancelarlo. Cancelalo desde el panel para liberar el stock."],
            `pedido-sin-pago-${orderId}`
          );
        }
        return newAttempt(error, 502);
      }
    }

    // 5. Mail de confirmación del pedido recibido (no implica pago aprobado).
    // Si falla queda en el log, pero no bloquea la compra.
    const strong = (text: string) => `<strong style="color:#fff;">${text}</strong>`;
    const line = (text: string) => `<p style="color:#a1a1aa;">${text}</p>`;
    const shippingLine = shippingAddress
      ? escapeHtml([shippingAddress, shippingCity, shippingProvince, `CP ${shippingZip}`].join(", "))
      : "";

    const payBefore = `<strong style="color:#fff;">antes del ${formatDeadline(deadline)}</strong> (24 horas)`;
    const expiry = "<p>Si no recibimos el pago dentro de ese plazo, el pedido se cancela y el stock se libera.</p>";

    const nextStep = {
      mercadopago: `<p>Recibimos tu pedido. Tenés que pagarlo ${payBefore}. Cuando Mercado Pago apruebe el pago te mandamos otro mail.</p>${expiry}`,
      transferencia: `
        <p>Recibimos tu pedido. Para completarlo, transferí el total ${payBefore} a esta cuenta:</p>
        ${line(`Alias: ${strong(BANK_ALIAS)}<br>CVU: ${strong(BANK_CVU)}<br>Titular: ${strong(BANK_HOLDER)}`)}
        <p>Después enviá el comprobante junto con el número de pedido para que confirmemos tu compra.</p>
        ${expiry}`,
      efectivo: `<p>Recibimos tu pedido. Pagás en efectivo cuando pases a retirarlo por el local, ${payBefore}. Te vamos a contactar por email para coordinar el retiro.</p>${expiry}`,
    }[paymentMethod as "mercadopago" | "transferencia" | "efectivo"];

    await sendMail(
      {
        to: customerEmail,
        subject: "Recibimos tu pedido en DataWave",
        html: mailLayout(
          `¡Gracias por tu compra, ${escapeHtml(customerName)}!`,
          nextStep +
            line(`Número de pedido: ${strong(orderId)}`) +
            line(`Total: ${strong(formatPrice(totalAmount))}`) +
            (shippingLine && line(`Dirección de entrega: ${shippingLine}`)) +
            CONSUMER_RIGHTS_HTML,
          { path: "/seguimiento", label: "Seguí el estado de tu pedido acá" }
        ),
      },
      `pedido-${orderId}-cliente`
    );

    // Aviso interno de pedido nuevo
    const adminEmail = process.env.ADMIN_NOTIFICATION_EMAIL;
    if (adminEmail) {
      const itemsList = items
        .map((item) => `${item.quantity}x ${escapeHtml(item.name)} — ${formatPrice(item.price * item.quantity)}`)
        .join("<br>");

      await sendMail(
        {
          to: adminEmail,
          subject: `Nuevo pedido de ${customerName} — ${formatPrice(totalAmount)}`,
          html: mailLayout(
            "Nuevo pedido recibido",
            line(`Número de pedido: ${strong(orderId)}`) +
              line(`Cliente: ${strong(escapeHtml(customerName))} (${escapeHtml(customerEmail)})`) +
              line(`Método de pago: ${strong(paymentMethod)}`) +
              line(
                paymentMethod === "mercadopago"
                  ? `Vence el ${formatDeadline(deadline)} si Mercado Pago no aprueba el pago.`
                  : `Vence el ${formatDeadline(deadline)}: si recibís el pago antes, marcalo como pagado en el panel.`
              ) +
              (shipping
                ? line(`Envío a: ${shippingLine}`) +
                  line(
                    `Envío cobrado: ${strong(formatPrice(shippingCost))} (zona ${escapeHtml(shipping.zone)}, cotizado para el CP ${shippingZip})`
                  )
                : line("Retiro en el local")) +
              `<hr style="border-color:#27272a; margin:16px 0;">` +
              line(itemsList) +
              `<p style="margin-top:16px; font-weight:bold;">Total: ${formatPrice(totalAmount)}</p>`,
            { path: "/admin", label: "Ver en el panel de administración" }
          ),
        },
        `pedido-${orderId}-interno`
      );
    }

    // 6. Mercado Pago sigue en su sitio; transferencia y efectivo terminan acá
    return NextResponse.json(
      preference
        ? { id: preference.id, init_point: preference.init_point, orderId }
        : { success: true, orderId, paymentMethod, totalAmount, expiresAt: deadline }
    );
  } catch (error) {
    console.error("Error inesperado en el checkout:", error);
    return NextResponse.json(
      { error: "No pudimos procesar el pedido. Intentá de nuevo en unos minutos." },
      { status: 500 }
    );
  }
}