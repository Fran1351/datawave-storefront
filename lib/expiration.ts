// Vencimiento de pedidos impagos: a las 24 horas se cancelan y devuelven el stock.
//
// Se ejecuta al empezar cada checkout (app/api/checkout) y una vez por día desde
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
import { processPayment } from "@/lib/payments";
import { formatDeadline, IN_PROCESS_EXTRA_MS, PAYMENT_WINDOW_MS, paymentDeadline } from "@/lib/payment-deadline";
import { formatPrice } from "@/lib/utils";

const client = new MercadoPagoConfig({
  accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN || "",
  // Hay un cliente esperando: si no contesta rápido, el pedido queda para otra pasada
  options: { timeout: 3_000, maxRetries: 0 },
});

const COLUMNS = "id, status, paymentId, customerEmail, customerName, totalAmount, paymentMethod, createdAt";
const BATCH = 10;

type PendingRow = OrderRow & { paymentMethod: string | null; createdAt: string };

// Estados en los que el pago ya terminó sin plata para este pedido. Cualquier otro
// que no sea "approved" (pending, in_process, authorized...) todavía puede acreditarse.
const CLOSED_PAYMENT = ["rejected", "cancelled", "refunded", "charged_back"];

/** Pagos de Mercado Pago que impiden vencer el pedido. Lanza un error si no se puede consultar. */
async function findPayments(orderId: string): Promise<{ approved: string[]; inProcess: string[] }> {
  const { results } = await new Payment(client).search({
    options: { external_reference: orderId, sort: "date_created", criteria: "desc" },
  });
  if (!Array.isArray(results)) throw new Error("Mercado Pago no devolvió la lista de pagos");

  const open = results.filter(
    (payment) => payment.external_reference === orderId && !CLOSED_PAYMENT.includes(payment.status ?? "")
  );
  const ids = (approved: boolean) =>
    open.filter((payment) => (payment.status === "approved") === approved).map((payment) => String(payment.id));
  return { approved: ids(true), inProcess: ids(false) };
}

/** Vence un pedido pendiente fuera de plazo. Devuelve true si lo canceló esta pasada. */
async function expireOrder(supabase: Supabase, order: PendingRow): Promise<boolean> {
  const { data: items, error } = await supabase.from("OrderItem").select("id").eq("orderId", order.id).limit(1);
  if (error) throw new Error(`No se pudieron leer los items: ${error.message}`);
  if (items.length === 0) return closeIncomplete(supabase, order);

  let inProcess: string[] = [];

  // Transferencia y efectivo los confirma el dueño: no hay nada que consultar
  if (order.paymentMethod !== "transferencia" && order.paymentMethod !== "efectivo") {
    const payments = await findPayments(order.id);
    if (payments.approved.length > 0) {
      // Se perdió el aviso: lo procesamos como si llegara ahora
      for (const paymentId of payments.approved) await processPayment(supabase, paymentId);
      return false;
    }

    inProcess = payments.inProcess;
    const overdue = Date.now() - paymentDeadline(order);
    if (inProcess.length > 0 && overdue < IN_PROCESS_EXTRA_MS) {
      // Solo durante las primeras 24 horas, que es lo que Resend recuerda la
      // clave: así el aviso sale una vez y no todos los días
      if (overdue < PAYMENT_WINDOW_MS) {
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

  if (inProcess.length > 0) {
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

/**
 * Una pasada: vence los pedidos impagos fuera de plazo y cierra los cambios de
 * stock que quedaron cortados. Un pedido que falla no frena a los demás y queda
 * para la próxima. Después de `budgetMs` no empieza ninguno más.
 */
export async function expireOrders(
  supabase: Supabase,
  { limit, budgetMs }: { limit: number; budgetMs: number }
): Promise<ExpirationResult> {
  const start = Date.now();
  const [pending, marked] = await Promise.all([
    supabase
      .from("Order")
      .select(COLUMNS)
      .eq("status", "PENDING")
      .lte("createdAt", new Date(start - PAYMENT_WINDOW_MS).toISOString())
      .order("createdAt", { ascending: true })
      .limit(200),
    supabase.from("Order").select(COLUMNS).like("paymentId", "stock:%").limit(50),
  ]);
  if (pending.error) throw new Error(`No se pudieron leer los pendientes: ${pending.error.message}`);
  if (marked.error) throw new Error(`No se pudieron leer los cortados: ${marked.error.message}`);

  const due = (pending.data as PendingRow[])
    .filter((order) => !order.paymentId?.startsWith("stock:") && paymentDeadline(order) <= start)
    // Al azar: los que esperan un pago en proceso no le tapan el lugar siempre a los demás
    .map((order) => ({ order, key: Math.random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ order }) => order);

  const result: ExpirationResult = { expired: 0, closed: 0, failed: 0, left: 0 };
  const tasks = [
    ...due.map((order) => async () => {
      if (await expireOrder(supabase, order)) result.expired++;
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

  const waiting = (data as PendingRow[]).filter((order) => paymentDeadline(order) > now);
  if (waiting.length === 0) return;

  await notifyOwner(
    `${waiting.length === 1 ? "hay 1 pedido" : `hay ${waiting.length} pedidos`} por vencer sin pago confirmado`,
    [
      "Si ya recibiste el pago, marcalos como pagados en el panel antes de que venzan. Si no, se cancelan solos y se libera el stock.",
      ...waiting.map(
        (order) =>
          `${order.id} (${order.paymentMethod}, ${formatPrice(Number(order.totalAmount))}): vence el ${formatDeadline(paymentDeadline(order))}`
      ),
    ],
    `por-vencer-${new Date(now).toISOString().slice(0, 10)}`
  );
}
