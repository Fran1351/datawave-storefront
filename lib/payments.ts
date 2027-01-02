// Qué hace cada estado de un pago de Mercado Pago con su pedido. Lo usan el
// webhook y el vencimiento de pedidos, para los pagos cuyo aviso se perdió.
import { MercadoPagoConfig, Payment } from "mercadopago";
import { CONSUMER_RIGHTS_HTML, mailLayout, notifyOwner, sendMail } from "@/lib/mail";
import {
  cancelledMark,
  cancelOrder,
  cancelReason,
  claim,
  closeInterrupted,
  mark,
  moveWithStock,
  readOrder,
  realPaymentId,
  type OrderRow,
  type Step,
  type Supabase,
} from "@/lib/orders";
import { escapeHtml } from "@/lib/utils";

const client = new MercadoPagoConfig({
  accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN || "",
  // Mercado Pago espera la respuesta unos 20 segundos; si no llegamos, reintenta
  options: { timeout: 5_000, maxRetries: 1 },
});

const MAX_ATTEMPTS = 5;

type PaymentInfo = Awaited<ReturnType<Payment["get"]>>;

/** Último paso de un pago aprobado: avisar al cliente o al dueño, y cerrar la marca. */
async function finishPaid(supabase: Supabase, order: OrderRow, step: Step, paymentId: string) {
  let result;

  if (step === "mail" || step === "reactivado") {
    const total = new Intl.NumberFormat("es-AR", {
      style: "currency",
      currency: "ARS",
      maximumFractionDigits: 0,
    }).format(Number(order.totalAmount));

    result = await sendMail(
      {
        to: order.customerEmail,
        subject: "¡Tu pago fue confirmado! - DataWave",
        html: mailLayout(
          `¡Gracias por tu compra, ${escapeHtml(order.customerName)}!`,
          `<p>Confirmamos que tu pago fue aprobado. Ya estamos preparando tu pedido.</p>
           <p style="color:#a1a1aa;">Número de pedido: <strong style="color:#fff;">${order.id}</strong></p>
           <p style="color:#a1a1aa;">Total pagado: ${total}</p>
           ${CONSUMER_RIGHTS_HTML}`,
          { path: "/seguimiento", label: "Seguí el estado de tu pedido acá" }
        ),
      },
      `pago-confirmado-${order.id}-${paymentId}`
    );
    if (result === "failed") {
      result = await notifyOwner(
        "no pudimos avisarle a un cliente que su pago fue aprobado",
        [`Pedido: ${order.id}`, `Pago: ${paymentId}`, "El pedido está pagado. Avisale vos al cliente."],
        `mail-fallido-${order.id}-${paymentId}`
      );
    }
    if (step === "reactivado" && result !== "retry") {
      result = await notifyOwner(
        "un pago reactivó un pedido cancelado",
        [
          `Pedido: ${order.id}`,
          `Pago: ${paymentId}`,
          "Estaba cancelado porque un pago anterior no se completó. Ahora está pagado, con el stock reservado de nuevo. Preparalo.",
        ],
        `reactivado-${order.id}-${paymentId}`
      );
    }
  } else {
    result = await notifyOwner(
      "pedido pagado sin stock confirmado",
      [
        `Pedido: ${order.id}`,
        `Pago: ${paymentId}`,
        "El pago se aprobó después de liberar el stock y no pudimos volver a reservarlo. Fijate si hay unidades antes de prepararlo. Al cliente no le mandamos el mail de confirmación.",
      ],
      `pagado-sin-stock-${order.id}-${paymentId}`
    );
  }

  if (result === "retry") {
    // Marca vencida: el reintento de Mercado Pago retoma desde este paso
    await claim(supabase, order, { paymentId: mark(step, paymentId, 0) });
    throw new Error(`Falta avisar del pedido ${order.id}`);
  }
  await claim(supabase, order, { paymentId });
}

async function handleApproved(supabase: Supabase, orderId: string, paymentId: string, info: PaymentInfo) {
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const { order, interrupted } = await readOrder(supabase, orderId);
    if (!order) {
      return mustNotify(
        "pago aprobado sin pedido",
        [
          `Pago: ${paymentId}`,
          `Pagado: ${info.transaction_amount} ${info.currency_id}`,
          `Referencia: ${orderId}`,
          "No existe ningún pedido con esa referencia. Buscá el pago en Mercado Pago y, si no lo reconocés, devolvelo.",
        ],
        `pago-sin-pedido-${paymentId}`
      );
    }

    if (!matchesTotal(info, order)) {
      return mustNotify(
        "pago aprobado que no coincide con el pedido",
        [
          `Pedido: ${orderId}`,
          `Pago: ${paymentId}`,
          `Pagado: ${info.transaction_amount} ${info.currency_id}`,
          `Total del pedido: ${order.totalAmount} ARS`,
          "No cambiamos el estado del pedido. Esa plata ya la cobraste: devolvela o, si está bien, marcá el pedido como pagado en el panel. Si sigue pendiente a los 4 días de creado, se cancela y se libera el stock.",
        ],
        `pago-distinto-${orderId}-${paymentId}`
      );
    }

    const samePayment = realPaymentId(order) === paymentId;

    if (order.status === "PAID" || order.status === "SHIPPED") {
      if (!samePayment) {
        return mustNotify(
          "posible cobro doble",
          [
            `Pedido: ${orderId}`,
            `Pago nuevo: ${paymentId}`,
            `Pago anterior: ${realPaymentId(order) ?? "sin número (marcado como pagado a mano)"}`,
            "El pedido ya figuraba pagado. Si son dos cobros, devolvé uno.",
          ],
          `cobro-doble-${orderId}-${paymentId}`
        );
      }
      if (!interrupted) return;
      // Un aviso anterior de este mismo pago quedó a medias: lo terminamos.
      // Si se cortó moviendo stock no lo repetimos, lo revisa el dueño.
      const step = interrupted === "stock" ? "revisar" : interrupted;
      const taken = await claim(supabase, order, { paymentId: mark(step, paymentId) });
      if (!taken) continue;
      return finishPaid(supabase, taken, step, paymentId);
    }

    if (order.status === "CANCELLED" && samePayment) {
      // Este pago ya se había acreditado y después cancelaron el pedido desde el
      // panel: un aviso repetido no lo revive
      if (interrupted) await closeInterrupted(supabase, order);
      return;
    }

    const reason = cancelReason(order);
    if (reason) {
      if (interrupted) {
        await closeInterrupted(supabase, order);
        continue;
      }
      await mustNotify(
        `entró un pago de un pedido ${reason === "vencido" ? "vencido" : "cancelado"}`,
        [
          `Pedido: ${orderId}`,
          `Pago: ${paymentId}`,
          ...(reason === "vencido" ? ["Se había cancelado solo porque pasaron las 24 horas sin pago."] : []),
          "El pedido sigue cancelado y al cliente no le avisamos nada. Devolvé el pago, o marcá el pedido como pagado en el panel y avisale vos.",
        ],
        `pago-de-cancelado-${orderId}-${paymentId}`
      );
      // Guardamos el pago para reconocerlo si repiten el aviso o si reactivan el pedido
      if (!realPaymentId(order)) {
        await claim(supabase, order, { paymentId: cancelledMark(reason, paymentId) });
      }
      return;
    }

    if (order.status === "PENDING" || (order.status === "CANCELLED" && interrupted)) {
      // El stock del pedido pendiente ya está reservado. Si un cambio anterior
      // se cortó moviéndolo, no sabemos cómo quedó: lo revisa el dueño.
      const step = interrupted ? "revisar" : "mail";
      const paid = await claim(supabase, order, { status: "PAID", paymentId: mark(step, paymentId) });
      if (!paid) continue;
      return finishPaid(supabase, paid, step, paymentId);
    }

    if (order.status === "CANCELLED") {
      const moved = await moveWithStock(supabase, order, "PAID", paymentId);
      if (!moved) continue;
      if (moved.result === "rejected") throw new Error(`No se pudo reservar el stock de ${orderId}`);

      const step = moved.result === "ok" ? "reactivado" : "revisar";
      const next = await claim(supabase, moved.order, { paymentId: mark(step, paymentId) });
      if (!next) continue;
      return finishPaid(supabase, next, step, paymentId);
    }

    return console.error("Pago aprobado para un pedido en estado inesperado:", order.status, orderId);
  }
  throw new Error(`El pedido ${orderId} cambió demasiadas veces`);
}

async function handleRejected(supabase: Supabase, orderId: string, paymentId: string) {
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const { order, interrupted } = await readOrder(supabase, orderId);
    if (!order) return console.error("El pago no corresponde a ningún pedido:", { orderId, paymentId });

    if (interrupted && (order.status === "PENDING" || order.status === "CANCELLED")) {
      await closeInterrupted(supabase, order, "CANCELLED");
      return;
    }

    // Un rechazo solo cancela un pedido pendiente. Uno pagado, enviado o ya
    // cancelado no cambia: el rechazo puede ser de otro intento de pago.
    if (order.status !== "PENDING") return;
    // Rechazo ya procesado de un pedido que después reactivaron desde el panel
    if (realPaymentId(order) === paymentId) return;

    const result = await cancelOrder(supabase, order, paymentId);
    if (result === null) continue;
    if (result === "rejected") throw new Error(`No se pudo devolver el stock de ${orderId}`);
    return;
  }
  throw new Error(`El pedido ${orderId} cambió demasiadas veces`);
}

/** Un pago aprobado solo vale si es por el importe y la moneda del pedido. */
export function matchesTotal(
  payment: { transaction_amount?: number; currency_id?: string },
  order: { totalAmount: number }
): boolean {
  const sameAmount = Math.abs(Number(payment.transaction_amount) - Number(order.totalAmount)) < 0.01;
  return sameAmount && payment.currency_id === "ARS";
}

/** Aviso al dueño que es lo único que hay para hacer: si falla, que Mercado Pago reintente. */
async function mustNotify(...args: Parameters<typeof notifyOwner>) {
  if ((await notifyOwner(...args)) === "retry") throw new Error("No se pudo avisar al dueño");
}

/**
 * Consulta un pago y aplica su estado al pedido. Se puede repetir: no duplica nada.
 * Lanza un error si hay que reintentar.
 */
export async function processPayment(supabase: Supabase, paymentId: string): Promise<void> {
  // Consultamos el pago directo a la API de Mercado Pago (nunca confiar
  // en el body de la notificación por sí solo, puede ser falsificado)
  let info: PaymentInfo;
  try {
    info = await new Payment(client).get({ id: paymentId });
  } catch (error: any) {
    if (error?.status !== 404) throw error;
    console.error("Mercado Pago no conoce el pago del aviso:", paymentId);
    return;
  }

  const orderId = info.external_reference;
  if (!orderId) return;

  switch (info.status) {
    case "approved":
      await handleApproved(supabase, orderId, paymentId, info);
      break;
    case "rejected":
    case "cancelled":
      await handleRejected(supabase, orderId, paymentId);
      break;
    case "refunded":
    case "charged_back": {
      const { order } = await readOrder(supabase, orderId);
      if (!order) break;
      await mustNotify(
        info.status === "refunded" ? "un pago fue devuelto" : "un cliente desconoció un pago",
        [
          `Pedido: ${orderId}`,
          `Pago: ${paymentId}`,
          "No cambiamos el estado del pedido ni el stock. Si corresponde, cancelalo desde el panel.",
        ],
        `${info.status}-${orderId}-${paymentId}`
      );
      break;
    }
    // pending, in_process y demás: todavía no hay nada definitivo
  }
}
