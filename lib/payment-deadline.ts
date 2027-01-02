// Plazo para pagar un pedido. Sin dependencias del servidor.

/** Decisión del dueño: 24 horas como máximo, para todos los medios de pago. */
export const PAYMENT_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Espera extra si Mercado Pago tiene un pago aprobado por otro importe, para que el
 * dueño lo resuelva, o uno en proceso (un cupón ya pagado o una
 * revisión, que según su documentación tarda hasta 2 días hábiles; 4 días corridos
 * en total cubren un fin de semana).
 */
export const IN_PROCESS_EXTRA_MS = 3 * PAYMENT_WINDOW_MS;

// "desde:fecha:idReal" en paymentId: el dueño volvió a dejar pendiente el pedido
// desde el panel y el plazo se cuenta desde ahí, no desde que se creó.
export const SINCE_MARK = /(?:^|:)desde:(\d+):(.*)$/;

/**
 * Fecha de la base a milisegundos. Las columnas son `timestamp` sin zona y llegan
 * sin la "Z" ("2027-01-02T09:58:16.705"): las leemos como UTC.
 * SUPUESTO A COMPROBAR: que la base trabaje en UTC (es lo normal en Supabase),
 * porque createdAt lo completa ella. En un pedido que nadie modificó, createdAt y
 * updatedAt (que lo manda la app en UTC) tienen que diferir en segundos, no en horas.
 */
export function parseDbDate(value: string | null | undefined): number {
  if (!value) return NaN;
  return Date.parse(/(Z|[+-]\d{2}(:?\d{2})?)$/i.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

/** Hasta cuándo se puede pagar, en milisegundos. NaN (nunca vence) si no se puede leer la fecha. */
export function paymentDeadline(order: { createdAt?: string; paymentId: string | null }): number {
  const since = order.paymentId?.match(SINCE_MARK);
  return (since ? Number(since[1]) : parseDbDate(order.createdAt)) + PAYMENT_WINDOW_MS;
}

/** "3/1, 14:05 h", en hora argentina. */
export function formatDeadline(date: number | string): string {
  const text = new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    day: "numeric",
    month: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(date));
  return `${text} h`;
}
