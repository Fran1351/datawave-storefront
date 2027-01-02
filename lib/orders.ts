// Cambios de estado de un pedido. Los usan el webhook, el panel y el checkout.
//
// Cada cambio es un UPDATE condicionado a lo que se leyó: si dos procesos
// compiten, uno solo obtiene la fila y solo ese mueve stock o manda mails.
//
// Mientras falta un paso posterior al UPDATE, paymentId guarda una marca
// "paso:fecha:idReal". Si el proceso se corta ahí, el próximo aviso encuentra
// la marca y lo retoma, en vez de duplicarlo o perderlo sin que nadie se entere.
//
// Un pedido que se canceló a propósito guarda "cancelado:motivo:idReal". Esa
// marca queda hasta que lo reactiven: un pago que llega después no lo revive
// solo. Sin ella, la cancelación fue por un pago rechazado o que no se inició.
// Uno que el dueño volvió a dejar pendiente guarda "desde:fecha:idReal", y su
// plazo para pagar se cuenta desde esa fecha (ver lib/payment-deadline.ts).
import { createAdminClient } from "@/lib/supabase-admin";
import { notifyOwner } from "@/lib/mail";
import { SINCE_MARK } from "@/lib/payment-deadline";

export type Supabase = ReturnType<typeof createAdminClient>;

export interface OrderRow {
  id: string;
  status: string;
  paymentId: string | null;
  customerEmail: string;
  customerName: string;
  totalAmount: number;
}

// stock: moviendo stock. mail: falta avisarle al cliente. revisar: falta avisarle al dueño.
// reactivado: falta avisarles a los dos que un pago revivió un pedido cancelado.
export type Step = "stock" | "mail" | "revisar" | "reactivado";

const MARK = /^(stock|mail|revisar|reactivado):(\d+):(.*)$/;
// panel: lo canceló el dueño. vencido: pasó el plazo sin pago. incompleto: se cortó al registrarse.
export type CancelReason = "panel" | "vencido" | "incompleto";
const CANCELLED_MARK = /^cancelado:(panel|vencido|incompleto):(.*)$/;
const MARK_MAX_AGE_MS = 2 * 60_000; // más que lo que tarda un pedido normal
const WAIT_MS = 300;
const MAX_WAITS = 10;

export function mark(step: Step, paymentId: string | null, at = Date.now()): string {
  return `${step}:${at}:${paymentId ?? ""}`;
}

/** Hay un cambio sin terminar y ya pasó tiempo de sobra: el proceso se cortó. */
export function isInterrupted(order: { paymentId: string | null }): boolean {
  const match = order.paymentId?.match(MARK);
  return !!match && Date.now() - Number(match[2]) > MARK_MAX_AGE_MS;
}

/** Lo que queda en paymentId al cerrar el paso en curso. Conserva las marcas que no son de un paso. */
export function settledPaymentId(order: { paymentId: string | null }): string | null {
  const match = order.paymentId?.match(MARK);
  return match ? match[3] || null : order.paymentId;
}

/** Id de pago real, sin ninguna marca. */
export function realPaymentId(order: OrderRow): string | null {
  const settled = settledPaymentId(order);
  const match = settled?.match(CANCELLED_MARK) ?? settled?.match(SINCE_MARK);
  return match ? match[2] || null : settled;
}

/** Valor de paymentId para un pedido que se cancela a propósito. */
export function cancelledMark(reason: CancelReason, paymentId: string | null): string {
  return `cancelado:${reason}:${paymentId ?? ""}`;
}

/** Por qué se canceló a propósito, o null si no fue a propósito. */
export function cancelReason(order: { status: string; paymentId: string | null }): CancelReason | null {
  if (order.status !== "CANCELLED") return null;
  const match = settledPaymentId(order)?.match(CANCELLED_MARK);
  return match ? (match[1] as CancelReason) : null;
}

/** Valor de paymentId para un pedido que vuelve a quedar pendiente: el plazo arranca de nuevo. */
export function pendingSinceMark(paymentId: string | null): string {
  return `desde:${Date.now()}:${paymentId ?? ""}`;
}

/**
 * Lee el pedido. Si otro proceso lo está terminando, lo espera unos segundos.
 * `interrupted` es el paso que quedó cortado, si quedó alguno.
 * Lanza un error si la base falla o si el otro proceso no termina.
 */
export async function readOrder(
  supabase: Supabase,
  orderId: string
): Promise<{ order: OrderRow | null; interrupted: Step | null }> {
  for (let i = 0; i < MAX_WAITS; i++) {
    const { data, error } = await supabase
      .from("Order")
      .select("id, status, paymentId, customerEmail, customerName, totalAmount")
      .eq("id", orderId)
      .single();

    if (error?.code === "PGRST116") return { order: null, interrupted: null };
    if (error) throw new Error(`No se pudo leer el pedido: ${error.message}`);

    const order = data as OrderRow;
    const match = order.paymentId?.match(MARK);
    if (!match) return { order, interrupted: null };
    if (Date.now() - Number(match[2]) > MARK_MAX_AGE_MS) {
      return { order, interrupted: match[1] as Step };
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
  }
  throw new Error(`El pedido ${orderId} todavía se está procesando`);
}

/** Aplica el cambio solo si el pedido sigue como se leyó. Devuelve el pedido nuevo, o null si otro ganó. */
export async function claim(
  supabase: Supabase,
  order: OrderRow,
  changes: { status?: string; paymentId?: string | null }
): Promise<OrderRow | null> {
  const query = supabase
    .from("Order")
    .update({ ...changes, updatedAt: new Date().toISOString() })
    .eq("id", order.id)
    .eq("status", order.status);

  const { data, error } = await (
    order.paymentId === null ? query.is("paymentId", null) : query.eq("paymentId", order.paymentId)
  ).select("id");

  if (error) throw new Error(`No se pudo actualizar el pedido: ${error.message}`);
  return data.length === 1 ? { ...order, ...changes } : null;
}

// rejected: la base lo rechazó y no movió nada. unknown: se cortó y no se sabe.
type StockResult = "ok" | "insufficient" | "rejected" | "unknown";

function stockResult(error: { message?: string; code?: string } | null): StockResult {
  if (!error) return "ok";
  console.error("Error al mover stock:", error);
  if (error.message?.includes("insufficient_stock")) return "insufficient";
  return error.code ? "rejected" : "unknown";
}

async function restoreOrderStock(supabase: Supabase, orderId: string): Promise<StockResult> {
  const { error } = await supabase.rpc("restore_stock_for_order", { order_id_input: orderId });
  return stockResult(error);
}

async function takeOrderStock(supabase: Supabase, orderId: string): Promise<StockResult> {
  const { data, error } = await supabase
    .from("OrderItem")
    .select("productId, quantity")
    .eq("orderId", orderId);
  if (error) {
    console.error("Error al leer los items del pedido:", error);
    return "rejected";
  }

  const { error: stockError } = await supabase.rpc("decrement_stock_for_order", {
    items: data.map((item) => ({ id: String(item.productId), quantity: item.quantity })),
  });
  return stockResult(stockError);
}

/**
 * Pasa el pedido a otro estado moviendo el stock una sola vez: lo devuelve al
 * cancelar y lo vuelve a descontar al salir de CANCELLED.
 *
 * - null: otro proceso cambió el pedido antes. No se hizo nada.
 * - "rejected": no se pudo mover el stock y el pedido volvió a como estaba.
 * - "insufficient": no alcanza el stock. El pedido queda en `to`, marcado con "stock".
 * - "unknown": el pedido queda en `to`, marcado con "stock", y hay que revisar el stock.
 * - "ok": queda en `to`, marcado con "stock". Falta cerrar la marca.
 */
export async function moveWithStock(
  supabase: Supabase,
  order: OrderRow,
  to: string,
  paymentId: string | null
): Promise<{ order: OrderRow; result: StockResult } | null> {
  const moved = await claim(supabase, order, { status: to, paymentId: mark("stock", paymentId) });
  if (!moved) return null;

  const result =
    to === "CANCELLED"
      ? await restoreOrderStock(supabase, order.id)
      : await takeOrderStock(supabase, order.id);

  if (result === "rejected") {
    const reverted = await claim(supabase, moved, { status: order.status, paymentId: order.paymentId });
    if (!reverted) throw new Error(`No se pudo revertir el pedido ${order.id}`);
    return { order: reverted, result };
  }
  return { order: moved, result };
}

/** Deja el aviso de stock incierto. Devuelve false si conviene reintentar el aviso. */
export async function notifyUncertainStock(orderId: string, status?: string): Promise<boolean> {
  const sent = await notifyOwner(
    "no pudimos confirmar el stock de un pedido",
    [
      `Pedido: ${orderId}`,
      "Una operación de stock se cortó y no sabemos si llegó a aplicarse. Compará el stock de sus productos con las unidades reales.",
      ...(status === "PAID"
        ? ["El pedido figura pagado. Fijate si hay unidades antes de prepararlo, y avisale al cliente: puede no haber recibido el mail."]
        : []),
    ],
    `stock-incierto-${orderId}`
  );
  return sent !== "retry";
}

/**
 * Un cambio anterior se cortó moviendo stock: no lo repetimos a ciegas, lo
 * revisa el dueño. Devuelve false si otro proceso lo cerró antes.
 */
export async function closeInterrupted(
  supabase: Supabase,
  order: OrderRow,
  status = order.status
): Promise<boolean> {
  if (!(await notifyUncertainStock(order.id, status))) throw new Error(`Falta avisar del pedido ${order.id}`);
  return !!(await claim(supabase, order, { status, paymentId: settledPaymentId(order) }));
}

/**
 * Cierra un pedido que quedó sin items porque el checkout se cortó justo después
 * de crearlo. Su stock sí se descontó, pero no quedó registrado de qué productos:
 * lo corrige el dueño. Devuelve false si otro proceso lo cerró antes.
 */
export async function closeIncomplete(supabase: Supabase, order: OrderRow): Promise<boolean> {
  const settled = cancelledMark("incompleto", null);
  const closed = await claim(supabase, order, { status: "CANCELLED", paymentId: mark("stock", settled) });
  if (!closed) return false;

  const sent = await notifyOwner(
    "una compra se cortó y dejó stock descontado",
    [
      `Pedido: ${order.id}`,
      `Total: ${order.totalAmount} ARS`,
      "Se descontó el stock, pero el pedido quedó sin productos y no sabemos cuáles eran. Lo cancelamos. Compará el stock con las unidades reales.",
    ],
    `pedido-sin-items-${order.id}`
  );
  // Si falta avisar, la marca vencida hace que la próxima pasada lo retome
  await claim(supabase, closed, { paymentId: sent === "retry" ? mark("stock", settled, 0) : settled });
  return true;
}

/**
 * Cancela un pedido y devuelve su stock.
 * - null: otro proceso lo cambió antes. "rejected": quedó como estaba.
 * - "unknown": quedó cancelado, pero hay que revisar el stock (ya se avisó).
 */
export async function cancelOrder(
  supabase: Supabase,
  order: OrderRow,
  paymentId: string | null
): Promise<"ok" | "rejected" | "unknown" | null> {
  const moved = await moveWithStock(supabase, order, "CANCELLED", paymentId);
  if (!moved || moved.result === "rejected") return moved && "rejected";

  const ok = moved.result === "ok";
  if (!ok && !(await notifyUncertainStock(order.id))) {
    // Dejamos la marca vencida: el próximo aviso vuelve a intentar avisar
    await claim(supabase, moved.order, { paymentId: mark("stock", paymentId, 0) });
    return "unknown";
  }
  await claim(supabase, moved.order, { paymentId });
  return ok ? "ok" : "unknown";
}
