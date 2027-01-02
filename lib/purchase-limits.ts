// Topes de cada compra. Los usan el carrito, para avisar, y el servidor, que es el que decide.
export const MAX_PER_PRODUCT = 10;
export const MAX_PRODUCTS = 20;
export const MAX_UNITS = 50;

/** Mensaje si el carrito supera algún tope, o null si está bien. */
export function purchaseLimitError(items: { name: string; quantity: number }[]): string | null {
  const over = items.find((item) => item.quantity > MAX_PER_PRODUCT);
  if (over) {
    return `Podés llevar hasta ${MAX_PER_PRODUCT} unidades de "${over.name}" por compra. Bajá la cantidad en tu carrito.`;
  }
  if (items.length > MAX_PRODUCTS) {
    return `Podés llevar hasta ${MAX_PRODUCTS} productos distintos por compra y tenés ${items.length}. Sacá ${items.length - MAX_PRODUCTS} de tu carrito.`;
  }
  const units = items.reduce((acc, item) => acc + item.quantity, 0);
  if (units > MAX_UNITS) {
    return `Podés llevar hasta ${MAX_UNITS} unidades por compra y tenés ${units}. Sacá ${units - MAX_UNITS} de tu carrito.`;
  }
  return null;
}
