"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import Image from "next/image";
import { useCart } from "@/app/context/CartContext";
import { clearAttempt, getAttemptId } from "@/app/lib/checkout-attempt";
import { CONTACT_EMAIL } from "@/lib/contact";
import { formatDeadline } from "@/lib/payment-deadline";
import { BANK_ALIAS, BANK_CVU, BANK_HOLDER } from "@/lib/payment-info";

type PaymentMethod = "mercadopago" | "transferencia" | "efectivo";

interface ShippingQuote {
  cost: number;
  zone: string;
  source: "correoargentino" | "estimado";
}

export default function CheckoutPage() {
  const { cart, totalPrice, clearCart, syncCart, limitError, limitNotice } = useCart();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("mercadopago");
  const [confirmedOrder, setConfirmedOrder] = useState<{
    id: string;
    method: PaymentMethod;
    total: number;
    expiresAt: number;
  } | null>(null);

  const [formData, setFormData] = useState({
    name: "",
    email: "",
    address: "",
    city: "",
    province: "",
    zip: "",
  });

  const [shippingQuote, setShippingQuote] = useState<ShippingQuote | null>(null);
  const [isQuoting, setIsQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const submittingRef = useRef(false); // el estado llega tarde para frenar un doble envío
  const confirmationRef = useRef<HTMLHeadingElement>(null);

  // Al confirmar, la pantalla cambia entera: llevamos la vista y el foco al resultado
  useEffect(() => {
    if (!confirmedOrder) return;
    window.scrollTo(0, 0);
    confirmationRef.current?.focus({ preventScroll: true });
  }, [confirmedOrder]);

  // Si vuelve con "atrás" desde Mercado Pago, el navegador puede restaurar la
  // página tal como quedó, con el botón bloqueado
  useEffect(() => {
    const handlePageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      submittingRef.current = false;
      setIsSubmitting(false);
    };
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  const requiresShipping = paymentMethod !== "efectivo";
  const shippingCost = requiresShipping ? shippingQuote?.cost ?? 0 : 0;
  const grandTotal = totalPrice + shippingCost;

  // Cotiza el envío automáticamente (con debounce) cada vez que cambia el CP
  useEffect(() => {
    if (!requiresShipping) {
      setShippingQuote(null);
      setQuoteError(null);
      return;
    }

    const digits = formData.zip.replace(/\D/g, "");
    if (digits.length < 4) {
      setShippingQuote(null);
      setQuoteError(null);
      return;
    }

    if (debounceRef.current) clearTimeout(debounceRef.current);

    debounceRef.current = setTimeout(async () => {
      setIsQuoting(true);
      setQuoteError(null);
      try {
        const res = await fetch("/api/shipping/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ zip: formData.zip }),
        });
        const data = await res.json();

        if (!res.ok) {
          setShippingQuote(null);
          setQuoteError(data.error || "No se pudo calcular el envío.");
        } else {
          setShippingQuote(data);
        }
      } catch (error) {
        console.error("Error cotizando envío:", error);
        setShippingQuote(null);
        setQuoteError("Error de conexión al calcular el envío.");
      } finally {
        setIsQuoting(false);
      }
    }, 600);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [formData.zip, requiresShipping]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((prev) => ({ ...prev, [e.target.name]: e.target.value }));
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();

    if (requiresShipping && !shippingQuote) {
      alert("Ingresá un código postal válido para calcular el envío.");
      return;
    }

    if (submittingRef.current) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    let redirecting = false;

    try {
      const items = cart.map((item) => ({
        id: String(item.id),
        title: item.name,
        unit_price: Number(item.price),
        quantity: Number(item.quantity),
        currency_id: "ARS",
      }));

      const order = {
        items,
        customerName: formData.name,
        customerEmail: formData.email,
        shippingAddress: requiresShipping ? formData.address : "",
        shippingCity: requiresShipping ? formData.city : "",
        shippingProvince: requiresShipping ? formData.province : "",
        shippingZip: requiresShipping ? formData.zip : "",
        shippingCost,
        paymentMethod,
      };

      const send = async () => {
        const response = await fetch("/api/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ...order, orderId: getAttemptId(order) }),
        });
        return { response, data: await response.json() };
      };

      let { response, data } = await send();

      // El intento anterior ya se cerró (por ejemplo, rechazaron el pago):
      // arrancamos otro solo, sin pedirle al cliente que confirme de nuevo
      if (response.status === 409 && data.code === "NEW_ATTEMPT") {
        clearAttempt();
        ({ response, data } = await send());
      }

      if (!response.ok) {
        // Cambió un precio o el envío: mostramos los valores vigentes para que
        // el cliente los revise y vuelva a confirmar
        if (data.code === "TOTAL_CHANGED") {
          syncCart(data.items);
          if (data.shipping) setShippingQuote(data.shipping);
        }
        if (data.code === "NEW_ATTEMPT") clearAttempt();
        alert(data.error || "Hubo un error al procesar el pedido.");
        return;
      }

      if (paymentMethod === "mercadopago") {
        if (data.init_point) {
          redirecting = true;
          window.location.href = data.init_point;
        } else {
          alert("Hubo un error al iniciar la preferencia de pago.");
        }
        return;
      }

      // Transferencia o efectivo: mostramos instrucciones en la misma página
      setConfirmedOrder({
        id: data.orderId,
        method: paymentMethod,
        total: data.totalAmount,
        expiresAt: data.expiresAt,
      });
      clearCart();
      clearAttempt();
    } catch (error) {
      console.error("Error en el checkout:", error);
      alert(
        "No pudimos confirmar si tu pedido se registró. Revisá tu conexión y volvé a confirmar: si ya se había registrado, no se duplica."
      );
    } finally {
      // Si está yendo a Mercado Pago, el botón queda bloqueado hasta salir
      if (!redirecting) {
        submittingRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  // Pantalla de confirmación (transferencia / efectivo)
  if (confirmedOrder) {
    return (
      <main className="min-h-screen bg-zinc-950 text-white pt-36 pb-20 px-6 max-w-2xl mx-auto">
        <div className="bg-zinc-900/40 border border-zinc-800/80 rounded-2xl p-8 backdrop-blur-xl text-center">
          <div className="w-14 h-14 rounded-full bg-cyan-400/10 border border-cyan-400/30 flex items-center justify-center mx-auto mb-6">
            <span className="text-cyan-400 text-2xl">✓</span>
          </div>
          <h1 ref={confirmationRef} tabIndex={-1} className="text-2xl font-black mb-2 outline-none">
            ¡PEDIDO REGISTRADO!
          </h1>
          <p className="text-zinc-400 text-sm mb-8">
            Número de pedido: <span className="text-white font-mono break-all">{confirmedOrder.id}</span>
          </p>

          {confirmedOrder.method === "transferencia" ? (
            <div className="text-left bg-zinc-950 border border-zinc-800 rounded-xl p-6 space-y-3">
              <h2 className="font-bold text-sm uppercase tracking-wider text-cyan-400 mb-2">
                Datos para transferir
              </h2>
              <div className="flex justify-between text-sm">
                <span className="text-zinc-400">Alias</span>
                <span className="font-mono font-semibold">{BANK_ALIAS}</span>
              </div>
              <div className="flex justify-between gap-4 text-sm">
                <span className="text-zinc-400">CVU</span>
                <span className="font-mono font-semibold text-right break-all">{BANK_CVU}</span>
              </div>
              <div className="flex justify-between gap-4 text-sm">
                <span className="text-zinc-400">Titular</span>
                <span className="font-semibold text-right">{BANK_HOLDER}</span>
              </div>
              <div className="flex justify-between text-sm border-t border-zinc-800 pt-3">
                <span className="text-zinc-400">Monto</span>
                <span className="font-bold">${confirmedOrder.total.toLocaleString("es-AR")}</span>
              </div>
              <p className="text-xs text-zinc-500 pt-2">
                Enviá el comprobante junto con el número de pedido por
                WhatsApp o email para que confirmemos tu compra.
              </p>
            </div>
          ) : (
            <div className="text-left bg-zinc-950 border border-zinc-800 rounded-xl p-6 space-y-3">
              <h2 className="font-bold text-sm uppercase tracking-wider text-cyan-400 mb-2">
                Retiro en el local
              </h2>
              <p className="text-sm text-zinc-400">
                Tu pedido quedó reservado. Pagás en efectivo cuando pases a
                retirarlo por el local.
              </p>
              <div className="flex justify-between text-sm border-t border-zinc-800 pt-3">
                <span className="text-zinc-400">Total a abonar</span>
                <span className="font-bold">${confirmedOrder.total.toLocaleString("es-AR")}</span>
              </div>
              <p className="text-xs text-zinc-500 pt-2">
                Te vamos a contactar por email para coordinar el retiro.
                Mencioná el número de pedido.
              </p>
            </div>
          )}

          <p className="text-sm text-amber-200 border border-amber-500/30 bg-amber-500/10 rounded-xl p-4 mt-6">
            {confirmedOrder.method === "transferencia" ? "Transferí" : "Retiralo y pagalo"} antes del{" "}
            <strong>{formatDeadline(confirmedOrder.expiresAt)}</strong> (24 horas). Si no recibimos el pago
            dentro de ese plazo, el pedido se cancela y el stock se libera.
          </p>

          <p className="text-sm text-zinc-400 mt-6">
            Guardá el número: con él y tu email podés{" "}
            <Link href="/seguimiento" className="text-cyan-400 hover:underline">
              ver el estado del pedido
            </Link>
            .
          </p>

          <p className="text-sm text-zinc-400 mt-4">
            Si te arrepentís, tenés 10 días corridos desde que recibís el producto para avisarnos, sin
            costo. Usá el{" "}
            <Link href="/arrepentimiento" className="text-cyan-400 hover:underline">
              Botón de arrepentimiento
            </Link>{" "}
            o escribinos a {CONTACT_EMAIL}.
          </p>

          <Link
            href="/productos"
            className="inline-block mt-8 bg-cyan-400 text-black font-bold px-6 py-3 rounded-full text-sm hover:bg-cyan-300 transition"
          >
            Seguir comprando
          </Link>
        </div>
      </main>
    );
  }

  if (cart.length === 0) {
    return (
      <main className="min-h-screen bg-zinc-950 text-white pt-36 pb-20 px-6 text-center flex flex-col items-center justify-center">
        <h1 className="text-2xl font-bold mb-4">Tu carrito está vacío</h1>
        <p className="text-zinc-400 text-sm mb-6">Agregá productos al carrito antes de proceder al pago.</p>
        <Link
          href="/productos"
          className="bg-cyan-400 text-black font-bold px-6 py-3 rounded-full text-sm hover:bg-cyan-300 transition"
        >
          Explorar Catálogo
        </Link>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-white pt-32 pb-20 px-6 max-w-7xl mx-auto">
      <div className="mb-10">
        <h1 className="text-3xl font-black tracking-tight">FINALIZAR COMPRA</h1>
        <p className="text-zinc-400 text-sm mt-1">Completá tus datos para continuar con el pago seguro.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-12">
        {/* Formulario de Checkout */}
        <form onSubmit={handleCheckout} className="lg:col-span-7 space-y-8">
          {/* Datos Personales y Envío */}
          <section className="bg-zinc-900/40 border border-zinc-800/80 rounded-2xl p-6 backdrop-blur-xl">
            <h2 className="text-sm font-mono text-cyan-400 tracking-wider uppercase mb-4">
              1. Información de Envío y Contacto
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs text-zinc-400 mb-1">Nombre Completo</label>
                <input
                  type="text"
                  name="name"
                  required
                  maxLength={100}
                  value={formData.name}
                  onChange={handleChange}
                  placeholder="Juan Pérez"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-cyan-400 transition"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-zinc-400 mb-1">Correo Electrónico</label>
                <input
                  type="email"
                  name="email"
                  required
                  maxLength={254}
                  value={formData.email}
                  onChange={handleChange}
                  placeholder="juan@ejemplo.com"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-cyan-400 transition"
                />
              </div>

              {requiresShipping && (
                <>
                  <div className="sm:col-span-2">
                    <label className="block text-xs text-zinc-400 mb-1">Dirección de Entrega</label>
                    <input
                      type="text"
                      name="address"
                      required
                      maxLength={200}
                      value={formData.address}
                      onChange={handleChange}
                      placeholder="Av. Corrientes 1234"
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-cyan-400 transition"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Ciudad</label>
                    <input
                      type="text"
                      name="city"
                      required
                      maxLength={100}
                      value={formData.city}
                      onChange={handleChange}
                      placeholder="Ciudad"
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-cyan-400 transition"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Provincia</label>
                    <input
                      type="text"
                      name="province"
                      required
                      maxLength={100}
                      value={formData.province}
                      onChange={handleChange}
                      placeholder="Provincia"
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-cyan-400 transition"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Código Postal</label>
                    <input
                      type="text"
                      name="zip"
                      required
                      value={formData.zip}
                      onChange={handleChange}
                      placeholder="C1000"
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:border-cyan-400 transition"
                    />
                    {isQuoting && (
                      <p className="text-xs mt-1.5 text-zinc-500">Calculando envío...</p>
                    )}
                    {!isQuoting && shippingQuote && (
                      <p className="text-xs mt-1.5 text-cyan-400">
                        {shippingQuote.zone}: ${shippingQuote.cost.toLocaleString("es-AR")}
                        {shippingQuote.source === "estimado" && " (estimado)"}
                      </p>
                    )}
                    {!isQuoting && quoteError && (
                      <p className="text-xs mt-1.5 text-amber-400">{quoteError}</p>
                    )}
                  </div>
                </>
              )}
            </div>
          </section>

          {/* Método de pago */}
          <section className="bg-zinc-900/40 border border-zinc-800/80 rounded-2xl p-6 backdrop-blur-xl">
            <h2 className="text-sm font-mono text-cyan-400 tracking-wider uppercase mb-4">
              2. Método de Pago
            </h2>
            <div className="space-y-3">
              {[
                { id: "mercadopago", label: "Mercado Pago", desc: "Tarjeta, débito o dinero en cuenta" },
                { id: "transferencia", label: "Transferencia bancaria", desc: "Alias / CVU, confirmás con el comprobante" },
                { id: "efectivo", label: "Efectivo — Retiro en el local", desc: "Pagás cuando vas a buscar tu pedido, sin costo de envío" },
              ].map((option) => (
                <label
                  key={option.id}
                  className={`flex items-start gap-3 border rounded-lg p-4 cursor-pointer transition ${
                    paymentMethod === option.id
                      ? "border-cyan-400/70 bg-cyan-400/5"
                      : "border-zinc-800 hover:border-zinc-700"
                  }`}
                >
                  <input
                    type="radio"
                    name="paymentMethod"
                    value={option.id}
                    checked={paymentMethod === option.id}
                    onChange={() => setPaymentMethod(option.id as PaymentMethod)}
                    className="mt-1 accent-cyan-400"
                  />
                  <div>
                    <p className="font-semibold text-sm">{option.label}</p>
                    <p className="text-xs text-zinc-400">{option.desc}</p>
                  </div>
                </label>
              ))}
            </div>
          </section>

          {(limitError || limitNotice) && (
            <p role="status" className="text-sm text-amber-200 border border-amber-500/30 bg-amber-500/10 rounded-2xl p-4">
              {limitError || limitNotice}{" "}
              <Link href="/carrito" className="text-cyan-400 hover:underline">
                Ver carrito
              </Link>
            </p>
          )}

          {/* Plazo para pagar */}
          <p className="text-sm text-amber-200 leading-relaxed border border-amber-500/30 bg-amber-500/10 rounded-2xl p-4">
            <strong>
              {
                {
                  mercadopago: "Tenés 24 horas para completar el pago en Mercado Pago.",
                  transferencia: "Tenés 24 horas para transferir y enviarnos el comprobante.",
                  efectivo: "Tenés 24 horas para retirar y pagar en el local.",
                }[paymentMethod]
              }
            </strong>{" "}
            Si no recibimos el pago dentro de las 24 horas, el pedido se cancela y el stock se libera.
          </p>

          {/* Derecho de arrepentimiento. Los enlaces abren aparte para no perder el formulario */}
          <p className="text-sm text-zinc-300 leading-relaxed border border-zinc-700 rounded-2xl p-4">
            <strong className="text-white">
              Tenés derecho a arrepentirte de esta compra dentro de los 10 días corridos desde que
              recibís el producto, sin dar motivos y sin costo.
            </strong>{" "}
            Conocé cómo hacerlo en{" "}
            <Link href="/arrepentimiento" target="_blank" className="text-cyan-400 hover:underline">
              Botón de arrepentimiento
            </Link>
            . Al confirmar, aceptás los{" "}
            <Link href="/terminos" target="_blank" className="text-cyan-400 hover:underline">
              Términos y Condiciones
            </Link>
            .
          </p>

          {/* Botón de Pago */}
          <button
            type="submit"
            disabled={isSubmitting || !!limitError || (requiresShipping && !shippingQuote)}
            className="w-full bg-gradient-to-r from-cyan-400 to-blue-500 hover:from-cyan-300 hover:to-blue-400 text-black font-extrabold py-4 rounded-full text-sm transition duration-300 hover:shadow-[0_0_25px_rgba(6,182,212,0.5)] active:scale-98 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {isSubmitting
              ? paymentMethod === "mercadopago"
                ? "CONECTANDO CON MERCADO PAGO..."
                : "PROCESANDO..."
              : paymentMethod === "mercadopago"
              ? `PAGAR $${grandTotal.toLocaleString("es-AR")} CON MERCADO PAGO`
              : `CONFIRMAR PEDIDO — $${grandTotal.toLocaleString("es-AR")}`}
          </button>
        </form>

        {/* Resumen de Compra */}
        <aside className="lg:col-span-5">
          <div className="bg-zinc-900/40 border border-zinc-800/80 rounded-2xl p-6 backdrop-blur-xl sticky top-36 space-y-6">
            <h2 className="text-sm font-mono text-zinc-400 uppercase tracking-wider border-b border-zinc-800 pb-4">
              Resumen del Pedido ({cart.reduce((acc, i) => acc + i.quantity, 0)})
            </h2>

            <div className="space-y-4 max-h-[350px] overflow-y-auto pr-2">
              {cart.map((item) => (
                <div key={item.id} className="flex items-center gap-4">
                  <div className="relative w-14 h-14 bg-white rounded-xl overflow-hidden shrink-0">
                    <Image
                      src={item.image || "/placeholder.png"}
                      alt={item.name}
                      fill
                      className="object-contain p-2"
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-white truncate">{item.name}</p>
                    <p className="text-xs text-zinc-400 mt-0.5">Cant: {Number(item.quantity)}</p>
                  </div>
                  <p className="text-sm font-bold text-white">
                    ${(Number(item.price) * Number(item.quantity)).toLocaleString("es-AR")}
                  </p>
                </div>
              ))}
            </div>

            <div className="border-t border-zinc-800 pt-4 space-y-2 text-xs">
              <div className="flex justify-between text-zinc-400">
                <span>Subtotal</span>
                <span>${totalPrice.toLocaleString("es-AR")}</span>
              </div>
              <div className="flex justify-between text-zinc-400">
                <span>Envío {shippingQuote ? `(${shippingQuote.zone})` : ""}</span>
                <span
                  className={
                    !requiresShipping
                      ? "text-emerald-400 font-mono"
                      : shippingQuote
                      ? "text-white font-mono"
                      : "text-zinc-500 font-mono"
                  }
                >
                  {!requiresShipping
                    ? "RETIRO EN LOCAL"
                    : shippingQuote
                    ? `$${shippingQuote.cost.toLocaleString("es-AR")}`
                    : "Ingresá tu CP"}
                </span>
              </div>
              <div className="flex justify-between text-base font-extrabold text-white pt-2 border-t border-zinc-800/50">
                <span>Total</span>
                <span className="text-cyan-400">${grandTotal.toLocaleString("es-AR")}</span>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}