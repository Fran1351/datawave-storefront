import { NextResponse } from "next/server";
import { quoteShipping } from "@/lib/shipping";

export async function POST(request: Request) {
  try {
    const { zip } = await request.json();

    if (!zip || typeof zip !== "string") {
      return NextResponse.json({ error: "Falta el código postal." }, { status: 400 });
    }

    const quote = await quoteShipping(zip);
    if (!quote) {
      return NextResponse.json({ error: "Código postal no reconocido." }, { status: 404 });
    }

    return NextResponse.json(quote);
  } catch (error: any) {
    console.error("Error al cotizar el envío:", error);
    return NextResponse.json({ error: "Error al calcular el envío." }, { status: 500 });
  }
}