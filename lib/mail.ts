import { getResend } from "@/lib/resend";
import { CONTACT_EMAIL, WITHDRAWAL_SUBJECT } from "@/lib/contact";
import { escapeHtml } from "@/lib/utils";

/** "retry": falla pasajera, conviene reintentar. "failed": reintentar no lo arregla. */
export type MailResult = "sent" | "retry" | "failed";

/**
 * Manda un mail. `key` identifica al mail: si se vuelve a pedir el mismo,
 * Resend no lo repite (recuerda cada clave durante 24 horas).
 */
export async function sendMail(
  mail: { to: string; subject: string; html: string },
  key: string
): Promise<MailResult> {
  const resend = getResend();
  if (!resend) return "failed";

  try {
    const { error } = await resend.emails.send(
      { from: "DataWave <onboarding@resend.dev>", ...mail }, // luego migrás a tu dominio
      { idempotencyKey: key }
    );
    // 409: ya se mandó (o se está mandando) un mail con esta clave
    if (!error || error.statusCode === 409) return "sent";

    console.error(`Error al enviar el mail ${key}:`, error);
    const code = error.statusCode;
    return !code || code === 429 || code >= 500 ? "retry" : "failed";
  } catch (error) {
    console.error(`Error al enviar el mail ${key}:`, error);
    return "retry";
  }
}

/** Marco común de los mails. `content` es HTML: escapá antes los datos del cliente. */
export function mailLayout(title: string, content: string, link: { path: string; label: string }): string {
  return `
    <div style="font-family: sans-serif; background:#09090b; color:#fff; padding:24px; border-radius:16px;">
      <h1 style="color:#22d3ee;">${title}</h1>
      ${content}
      <p style="margin-top:16px;">
        <a href="${process.env.NEXT_PUBLIC_SITE_URL}${link.path}" style="color:#22d3ee;">${link.label}</a>
      </p>
    </div>
  `;
}

/** Derecho de arrepentimiento y garantía. Va en los mails de compra al cliente. */
export const CONSUMER_RIGHTS_HTML = `
  <p style="border:1px solid #22d3ee; border-radius:12px; padding:12px; color:#fff;">
    <strong>Derecho de arrepentimiento:</strong> podés cancelar esta compra dentro de los 10 días corridos desde que recibís el producto, sin dar motivos y sin costo. Escribinos a ${CONTACT_EMAIL} con el asunto "${WITHDRAWAL_SUBJECT}". Los productos nuevos tienen 6 meses de garantía legal desde la entrega; no se aplica a los que se consumen, como los perfumes.
  </p>
`;

/** Avisa al dueño de algo que hay que revisar a mano. Siempre queda también en el log. */
export async function notifyOwner(subject: string, lines: string[], key: string): Promise<MailResult> {
  console.error(`AVISO AL DUEÑO: ${subject}`, lines);

  const to = process.env.ADMIN_NOTIFICATION_EMAIL;
  if (!to) return "failed";

  return sendMail(
    {
      to,
      subject: `Revisar: ${subject}`,
      html: mailLayout(
        escapeHtml(subject),
        lines.map((line) => `<p style="color:#a1a1aa;">${escapeHtml(line)}</p>`).join(""),
        { path: "/admin", label: "Ver en el panel de administración" }
      ),
    },
    key
  );
}
