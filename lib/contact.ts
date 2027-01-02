// Datos de contacto públicos. Los usan las páginas, el footer y los mails.
export const CONTACT_EMAIL = "datawavee@gmail.com";
export const INSTAGRAM_URL = "https://instagram.com/datawavee__";

export const WITHDRAWAL_SUBJECT = "Arrepentimiento de compra";

/** Abre un email de arrepentimiento ya escrito. */
export const WITHDRAWAL_MAILTO = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(
  WITHDRAWAL_SUBJECT
)}&body=${encodeURIComponent(
  [
    "Hola, quiero arrepentirme de mi compra en DataWave.",
    "",
    "Nombre:",
    "Producto:",
    "Número de pedido (si lo tengo):",
    "Email usado en la compra:",
  ].join("\r\n")
)}`;
