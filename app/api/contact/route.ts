import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { EMAIL_REGEX, escapeHtml } from "@/lib/utils";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const name = text(body?.name).replace(/\s+/g, " ");
    const email = text(body?.email);
    const message = text(body?.message);

    if (!name || !email || !message) {
      return NextResponse.json(
        { error: "Faltan campos requeridos." },
        { status: 400 }
      );
    }

    if (name.length > 100 || email.length > 254 || message.length > 5000) {
      return NextResponse.json(
        { error: "El mensaje es demasiado largo: hasta 100 caracteres para el nombre y 5000 para el mensaje." },
        { status: 400 }
      );
    }

    if (!EMAIL_REGEX.test(email)) {
      return NextResponse.json(
        { error: "El email no es válido." },
        { status: 400 }
      );
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: process.env.GMAIL_USER, // tu dirección de Gmail
        pass: process.env.GMAIL_APP_PASSWORD, // contraseña de aplicación (NO tu contraseña normal)
      },
    });

    await transporter.sendMail({
      from: { name, address: process.env.GMAIL_USER || "" }, // Gmail exige que el "from" sea tu propia cuenta
      replyTo: email, // así al responder el mail le contestás directo al cliente
      to: process.env.CONTACT_TO_EMAIL || process.env.GMAIL_USER,
      subject: `Nuevo mensaje de contacto — ${name}`,
      text: `Nombre: ${name}\nEmail: ${email}\n\nMensaje:\n${message}`,
      html: `
        <div style="font-family: sans-serif; line-height: 1.6;">
          <h2>Nuevo mensaje desde el formulario de contacto</h2>
          <p><strong>Nombre:</strong> ${escapeHtml(name)}</p>
          <p><strong>Email:</strong> ${escapeHtml(email)}</p>
          <p><strong>Mensaje:</strong></p>
          <p>${escapeHtml(message).replace(/\n/g, "<br/>")}</p>
        </div>
      `,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error al enviar el email de contacto:", error);
    return NextResponse.json(
      { error: "No se pudo enviar el mensaje. Intentá de nuevo más tarde." },
      { status: 500 }
    );
  }
}