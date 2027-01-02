// Cada intento de compra tiene un UUID que el servidor usa como id del pedido.
// Reintentar lo mismo reutiliza el id y no duplica el pedido; cambiar el
// carrito o los datos genera otro. Del contenido solo guardamos un hash, para
// no dejar datos personales en el navegador.
const KEY = "datawave-checkout";

function hash(text: string): number {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) | 0;
  return h;
}

function read(): { id: string; hash: number } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    return typeof saved?.id === "string" ? saved : null;
  } catch {
    return null;
  }
}

export function getAttemptId(content: unknown): string {
  const contentHash = hash(JSON.stringify(content));
  const saved = read();
  if (saved?.hash === contentHash) return saved.id;

  const id = crypto.randomUUID();
  localStorage.setItem(KEY, JSON.stringify({ id, hash: contentHash }));
  return id;
}

export function currentAttemptId(): string | null {
  return read()?.id ?? null;
}

export function clearAttempt() {
  localStorage.removeItem(KEY);
}
