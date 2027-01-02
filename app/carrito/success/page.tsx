"use client";

import { Suspense, useEffect } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCart } from "@/app/context/CartContext";
import { clearAttempt, currentAttemptId } from "@/app/lib/checkout-attempt";

const CHECKS = 10;
const CHECK_INTERVAL_MS = 3_000;

function SuccessContent() {
  const searchParams = useSearchParams();
  const orderId = searchParams.get("external_reference");
  const { clearCart } = useCart();

  // Abrir esta página no prueba que haya un pago: vaciamos el carrito solo si el
  // pedido es el que se inició en este navegador y el servidor lo da por pagado.
  // El aviso de Mercado Pago puede tardar, así que preguntamos varias veces.
  useEffect(() => {
    if (!orderId || orderId !== currentAttemptId()) return;
    let active = true;

    (async () => {
      for (let i = 0; active && i < CHECKS; i++) {
        const data = await fetch("/api/orders/status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderId }),
        })
          .then((res) => res.json())
          .catch(() => null);

        if (!active) return;
        if (data?.paid) {
          clearCart();
          clearAttempt();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS));
      }
    })();

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  return (
    <main className="min-h-screen bg-zinc-950 text-white flex items-center justify-center px-6">
      <div className="max-w-md w-full bg-zinc-900/60 backdrop-blur-xl border border-emerald-500/30 rounded-3xl p-8 text-center">
        <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center">
          <svg className="w-8 h-8 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        </div>

        <h1 className="text-2xl font-bold mb-2">¡Pago aprobado!</h1>
        <p className="text-zinc-400 text-sm mb-6">
          Tu pedido fue confirmado. Te mandamos un email con los detalles.
        </p>

        {orderId && (
          <p className="text-zinc-500 text-xs font-mono mb-8 break-all">
            Pedido: {orderId}
          </p>
        )}

        <div className="flex flex-col gap-3">
          <Link
            href="/seguimiento"
            className="w-full bg-cyan-500 hover:bg-cyan-400 text-black font-bold py-3 rounded-xl transition"
          >
            Ver estado del pedido
          </Link>
          <Link
            href="/productos"
            className="w-full text-zinc-400 hover:text-white text-sm py-2 transition"
          >
            Seguir comprando
          </Link>
        </div>
      </div>
    </main>
  );
}

export default function CheckoutSuccessPage() {
  return (
    <Suspense fallback={null}>
      <SuccessContent />
    </Suspense>
  );
}