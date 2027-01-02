// Vencimiento de pedidos impagos: a las 24 horas se cancelan y devuelven el stock.
//
// Se ejecuta al empezar un checkout (app/api/checkout) y una vez por día desde
// el cron (app/api/cron/vencimientos). Pueden correr varias pasadas a la vez,
// incluso desde distintos proyectos con la misma base: cada pedido se toma con un
// UPDATE condicional (ver lib/orders.ts) y una sola lo cancela.
import { MercadoPagoConfig, Payment } from "mercadopago";
import { notifyOwner } from "@/lib/mail";
import {
  cancelledMark,
  cancelOrder,
  closeIncomplete,
  closeInterrupted,
  isInterrupted,
  realPaymentId,
  type OrderRow,
  type Supabase,
} from "@/lib/orders";
import { matchesTotal, processPayment } from "@/lib/payments";
import { formatDeadline, IN_PROCESS_EXTRA_MS, PAYMENT_WINDOW_MS, paymentDeadline } from "@/lib/payment-deadline";
import { formatPrice } from "@/lib/utils";

const client = new MercadoPagoConfig({
  accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN || "",
  // Hay un cliente esperando: si no contesta rápido, el pedido queda para otra pasada
  options: { timeout: 3_000, maxRetries: 0 },
});

const COLUMNS = "id, status, paymentId, customerEmail, customerName, totalAmount, paymentMethod, createdAt";
const BATCH = 10;
const PAGE = 500;
const MAX_PAGES = 10;
const RECHECK_MS = 10 * 60_000;

// Pedidos que esta instancia ya consultó y siguen esperando un pago. El checkout
// los deja para el final un rato, así no les tapan el lugar a los demás.
const waiting = new Map<string, number>();

type PendingRow = OrderRow & { paymentMethod: string | null; createdAt: string };

// Estados en los que el pago ya terminó sin plata para este pedido. Cualquier otro
// que no sea "approved" (pending, in_process, authorized...) todavía puede acreditarse.
const CLOSED_PAYMENT = ["rejected", "cancelled", "refunded", "charged_back"];

/** Pagos de Mercado Pago que impiden vencer el pedido. Lanza un error si no se puede consultar. */
async function findPayments(order: PendingRow) {
  const { results } = await new Payment(client).search({
    options: { external_reference: order.id, sort: "date_created", criteria: "desc" },
  });
  if (!Array.isArray(results)) throw new Error("Mercado Pago no devolvió la lista de pagos");

  const open = results.filter(
    (payment) => payment.external_reference === order.id && !CLOSED_PAYMENT.includes(payment.status ?? "")
  );
  const approved = open.filter((payment) => payment.status === "approved");
  return {
    approved: approved.map((payment) => String(payment.id)),
    matches: approved.some((payment) => matchesTotal(payment, order)),
    inProcess: open.filter((payment) => payment.status !== "approved").map((payment) => String(payment.id)),
  };
}

/**
 * Vence un pedido pendiente fuera de plazo. Devuelve true si lo canceló esta pasada.
 * Los avisos de pedidos que siguen esperando salen solo en la pasada diaria.
 */
async function expireOrder(supabase: Supabase, order: PendingRow, daily: boolean): Promise<boolean> {
  const { data: items, error } = await supabase.from("OrderItem").select("id").eq("orderId", order.id).limit(1);
  if (error) throw new Error(`No se pudieron leer los items: ${error.message}`);
  if (items.length === 0) return closeIncomplete(supabase, order);

  let inProcess: string[] = [];
  let approved: string[] = [];

  // Transferencia y efectivo los confirma el dueño: no hay nada que consultar
  if (order.paymentMethod !== "transferencia" && order.paymentMethod !== "efectivo") {
    const payments = await findPayments(order);
    ({ approved, inProcess } = payments);
    const overdue = Date.now() - paymentDeadline(order);
    const canWait = overdue < IN_PROCESS_EXTRA_MS;

    if (approved.length > 0) {
      // Se perdió el aviso: lo procesamos como si llegara ahora. Si es por otro
      // importe no cambia el pedido, solo avisa al dueño, y alcanza con una vez por día
      if (payments.matches || daily || !canWait) {
        for (const paymentId of approved) await processPayment(supabase, paymentId);
      }
      if (payments.matches) return false;
    }

    if (approved.length + inProcess.length > 0 && canWait) {
      if (waiting.size >= 5_000) waiting.clear();
      waiting.set(order.id, Date.now());
      // Solo el primer día (con margen, porque el cron no sale siempre a la misma
      // hora), que es lo que Resend recuerda la clave: así el aviso no se repite
      if (daily && approved.length === 0 && overdue < PAYMENT_WINDOW_MS + 60 * 60_000) {
        await notifyOwner(
          "un pedido pasó las 24 horas con un pago en proceso",
          [
            `Pedido: ${order.id}`,
            `Pago: ${inProcess.join(", ")}`,
            `Mercado Pago todavía no lo aprobó ni lo rechazó. Mantenemos el stock reservado hasta el ${formatDeadline(paymentDeadline(order) + IN_PROCESS_EXTRA_MS)}. Si no se acredita antes, el pedido se cancela.`,
          ],
          `pago-en-proceso-${order.id}`
        );
      }
      return false;
    }
  }

  // Si mientras consultábamos lo pagaron, lo cancelaron o lo reactivaron, el
  // UPDATE condicional no lo encuentra y no se hace nada
  const result = await cancelOrder(supabase, order, cancelledMark("vencido", realPaymentId(order)));
  if (result === null) return false;
  if (result === "rejected") throw new Error(`No se pudo devolver el stock de ${order.id}`);

  if (approved.length > 0) {
    await notifyOwner(
      "cancelamos un pedido que tiene plata cobrada",
      [
        `Pedido: ${order.id}`,
        `Pago: ${approved.join(", ")}`,
        `Total del pedido: ${order.totalAmount} ARS`,
        "El pago se aprobó por un importe o una moneda distintos y nadie lo resolvió a tiempo. Liberamos el stock. Devolvé la plata desde Mercado Pago o, si está bien, marcá el pedido como pagado en el panel. Al cliente no le avisamos nada.",
      ],
      `vencido-con-cobro-${order.id}`
    );
  } else if (inProcess.length > 0) {
    await notifyOwner(
      "cancelamos un pedido con un pago que nunca se definió",
      [
        `Pedido: ${order.id}`,
        `Pago: ${inProcess.join(", ")}`,
        "Pasó el plazo máximo de espera y liberamos el stock. Si el pago se acredita después, te avisamos para que lo devuelvas o reactives el pedido.",
      ],
      `vencido-en-proceso-${order.id}`
    );
  }
  return true;
}

export type ExpirationResult = { expired: number; closed: number; failed: number; left: number };

/** Pendientes creados hace más de 24 horas, de a páginas. */
async function findOverdue(supabase: Supabase, now: number, pages: number): Promise<PendingRow[]> {
  const orders: PendingRow[] = [];
  for (let page = 0; page < pages; page++) {
    const { data, error } = await supabase
      .from("Order")
      .select(COLUMNS)
      .eq("status", "PENDING")
      .lte("createdAt", new Date(now - PAYMENT_WINDOW_MS).toISOString())
      .order("createdAt", { ascending: true })
      .order("id", { ascending: true })
      .range(page * PAGE, (page + 1) * PAGE - 1);
    if (error) throw new Error(`No se pudieron leer los pendientes: ${error.message}`);
    orders.push(...(data as PendingRow[]));
    if (data.length < PAGE) break;
  }
  return orders;
}

/** Orden de atención: primero los que se vencen sin consultar a nadie, al final los que esperan un pago. */
function priority(order: PendingRow, now: number): number {
  if (now - (waiting.get(order.id) ?? 0) < RECHECK_MS) return 2;
  return order.paymentMethod === "transferencia" || order.paymentMethod === "efectivo" ? 0 : 1;
}

/**
 * Una pasada: vence los pedidos impagos fuera de plazo y cierra los cambios de
 * stock que quedaron cortados. Un pedido que falla no frena a los demás y queda
 * para la próxima. Después de `budgetMs` no empieza ninguno más. `daily` es la
 * pasada del cron: revisa todos y manda los avisos de los que siguen esperando.
 */
export async function expireOrders(
  supabase: Supabase,
  { limit, budgetMs, daily = false }: { limit: number; budgetMs: number; daily?: boolean }
): Promise<ExpirationResult> {
  const start = Date.now();
  const [pending, marked] = await Promise.all([
    findOverdue(supabase, start, daily ? MAX_PAGES : 1),
    supabase.from("Order").select(COLUMNS).like("paymentId", "stock:%").limit(50),
  ]);
  if (marked.error) throw new Error(`No se pudieron leer los cortados: ${marked.error.message}`);

  const due = pending
    .filter((order) => !order.paymentId?.startsWith("stock:") && paymentDeadline(order) <= start)
    // Dentro de la misma prioridad, al azar: uno que falla siempre no frena a los demás
    .map((order) => ({ order, key: priority(order, start) + Math.random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ order }) => order);

  const result: ExpirationResult = { expired: 0, closed: 0, failed: 0, left: 0 };
  const tasks = [
    ...due.map((order) => async () => {
      if (await expireOrder(supabase, order, daily)) result.expired++;
    }),
    ...(marked.data as PendingRow[]).filter(isInterrupted).map((order) => async () => {
      if (await closeInterrupted(supabase, order)) result.closed++;
    }),
  ];

  let done = 0;
  while (done < Math.min(tasks.length, limit) && Date.now() - start < budgetMs) {
    const batch = tasks.slice(done, Math.min(done + BATCH, limit));
    for (const task of await Promise.allSettled(batch.map((run) => run()))) {
      if (task.status === "fulfilled") continue;
      result.failed++;
      console.error("Un pedido quedó para la próxima pasada de vencimientos:", task.reason);
    }
    done += batch.length;
  }
  result.left = tasks.length - done;
  return result;
}

/**
 * Aviso diario con los pedidos que el dueño confirma a mano. El cron corre una
 * vez por día y el plazo es de 24 horas: cada pedido aparece en un solo aviso.
 */
export async function notifyManualPayments(supabase: Supabase) {
  const now = Date.now();
  const { data, error } = await supabase
    .from("Order")
    .select(COLUMNS)
    .eq("status", "PENDING")
    .in("paymentMethod", ["transferencia", "efectivo"])
    .order("createdAt", { ascending: true })
    .limit(200);
  if (error) throw new Error(`No se pudieron leer los pedidos por confirmar: ${error.message}`);

  const unpaid = (data as PendingRow[]).filter((order) => paymentDeadline(order) > now);
  if (unpaid.length === 0) return;

  await notifyOwner(
    `${unpaid.length === 1 ? "hay 1 pedido" : `hay ${unpaid.length} pedidos`} por vencer sin pago confirmado`,
    [
      "Si ya recibiste el pago, marcalos como pagados en el panel antes de que venzan. Si no, se cancelan solos y se libera el stock.",
      ...unpaid.map(
        (order) =>
          `${order.id} (${order.paymentMethod}, ${formatPrice(Number(order.totalAmount))}): vence el ${formatDeadline(paymentDeadline(order))}`
      ),
    ],
    `por-vencer-${new Date(now).toISOString().slice(0, 10)}`
  );
}
