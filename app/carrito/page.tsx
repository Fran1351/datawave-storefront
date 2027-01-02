"use client";

import Link from "next/link";
import Image from "next/image";
import { useCart } from "@/app/context/CartContext";
import { useToast } from "@/app/context/ToastContext";
import { MAX_PER_PRODUCT } from "@/lib/purchase-limits";

export default function CartPage() {
  const { cart, removeFromCart, updateQuantity, clearCart, totalPrice, limitError, limitNotice } = useCart();
  const { showToast } = useToast();

  // Formatear precio numérico a moneda local
  const formatPrice = (amount: number) => {
    return new Intl.NumberFormat("es-AR", {
      style: "currency",
      currency: "ARS",
      maximumFractionDigits: 0,
    }).format(amount);
  };

  return (
    <main className="min-h-screen bg-zinc-950 text-white pt-32 pb-24 px-8 md:px-20">
      <div className="max-w-6xl mx-auto">
        <p className="text-zinc-500 uppercase tracking-widest text-sm">
          Resumen
        </p>
        <h1 className="text-4xl md:text-6xl font-bold mt-2 mb-10">
          Tu Carrito
        </h1>

        {cart.length === 0 ? (
          <div className="bg-zinc-900/40 border border-zinc-800 rounded-3xl p-12 text-center max-w-xl mx-auto my-12">
            <svg
              className="w-16 h-16 mx-auto text-zinc-600 mb-6"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
              />
            </svg>
            <h2 className="text-2xl font-bold mb-3">El carrito está vacío</h2>
            <p className="text-zinc-400 mb-8 leading-relaxed">
              Explorá nuestro catálogo y encontrá la mejor tecnología y accesorios.
            </p>
            <Link
              href="/productos"
              className="inline-block bg-white text-black px-8 py-4 rounded-full font-bold hover:bg-zinc-200 transition"
            >
              Explorar productos
            </Link>
          </div>
        ) : (
          <div className="grid lg:grid-cols-3 gap-12 items-start">
            {/* Lista de productos */}
            <div className="lg:col-span-2 space-y-4">
              {cart.map((item) => (
                <div
                  key={item.id}
                  className="bg-zinc-900/50 border border-zinc-800/80 rounded-2xl p-5 flex flex-col sm:flex-row items-center gap-6 justify-between"
                >
                  <div className="flex items-center gap-5 w-full sm:w-auto">
                    <div className="bg-white rounded-xl relative aspect-square w-20 flex-shrink-0 overflow-hidden">
                      <Image
                        src={item.image || "/placeholder.png"}
                        alt={item.name}
                        fill
                        sizes="80px"
                        className="object-contain p-2"
                      />
                    </div>
                    <div>
                      <h3 className="font-bold text-lg">{item.name}</h3>
                      <p className="text-zinc-400 text-sm">{formatPrice(Number(item.price))}</p>
                      {item.quantity >= MAX_PER_PRODUCT && (
                        <p className="text-amber-300 text-xs mt-1">Máximo {MAX_PER_PRODUCT} unidades por compra</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-6 w-full sm:w-auto border-t sm:border-0 border-zinc-800 pt-4 sm:pt-0">
                    {/* Control de cantidad */}
                    <div className="flex items-center bg-zinc-950 border border-zinc-800 rounded-full">
                      <button
                        onClick={() => updateQuantity(item.id, item.quantity - 1)}
                        className="px-3 py-1 text-zinc-400 hover:text-white transition"
                        aria-label="Disminuir cantidad"
                      >
                        -
                      </button>
                      <span className="px-3 font-semibold text-sm">
                        {item.quantity}
                      </span>
                      <button
                        onClick={() => {
                          if (!updateQuantity(item.id, item.quantity + 1)) {
                            showToast("Llegaste al máximo de unidades disponibles para una compra");
                          }
                        }}
                        className="px-3 py-1 text-zinc-400 hover:text-white transition"
                        aria-label="Aumentar cantidad"
                      >
                        +
                      </button>
                    </div>

                    {/* Subtotal e botón de quitar */}
                    <div className="text-right">
                      <p className="font-bold">
                        {formatPrice((Number(item.price) || 0) * Number(item.quantity))}
                      </p>
                    </div>

                    <button
                      onClick={() => removeFromCart(item.id)}
                      className="text-zinc-500 hover:text-red-400 p-2 transition"
                      aria-label="Eliminar producto"
                    >
                      <svg
                        className="w-5 h-5"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                        />
                      </svg>
                    </button>
                  </div>
                </div>
              ))}

              <div className="flex justify-between items-center pt-4">
                <button
                  onClick={clearCart}
                  className="text-zinc-500 hover:text-zinc-300 text-sm transition"
                >
                  Vaciar carrito
                </button>
                <Link
                  href="/productos"
                  className="text-sm font-semibold hover:underline"
                >
                  + Seguir comprando
                </Link>
              </div>
            </div>

            {/* Resumen del Pedido */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-8 sticky top-36">
              <h2 className="text-xl font-bold mb-6">Resumen del pedido</h2>

              <div className="space-y-4 text-sm">
                <div className="flex justify-between text-zinc-400">
                  <span>Subtotal</span>
                  <span className="text-white font-medium">
                    {formatPrice(totalPrice)}
                  </span>
                </div>
                <div className="flex justify-between text-zinc-400">
                  <span>Envío</span>
                  <span>Se calcula en el próximo paso</span>
                </div>

                <div className="border-t border-zinc-800 pt-4 flex justify-between text-base font-bold text-white">
                  <span>Total</span>
                  <span className="text-xl">{formatPrice(totalPrice)}</span>
                </div>
              </div>

              {(limitError || limitNotice) && (
                <p role="status" className="mt-6 text-sm text-amber-200 border border-amber-500/30 bg-amber-500/10 rounded-2xl p-4">
                  {limitError || limitNotice}
                </p>
              )}

              <Link
                href="/checkout"
                className="mt-8 block text-center w-full bg-white text-black font-bold py-4 rounded-full hover:bg-zinc-200 transition"
              >
                Iniciar compra
              </Link>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}