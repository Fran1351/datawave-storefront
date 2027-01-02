# DataWave: ficha de la empresa

Lectura obligatoria para todos los agentes. Si algo de acá contradice al código, vale el código: avisalo en tu informe.

## El negocio

Tienda online argentina de tecnología y accesorios: fundas, vidrios templados, cargadores, audio, relojes, perfumes y bazar. Hace envíos a todo el país y permite retiro en el local. Se cobra con Mercado Pago, transferencia o efectivo.

## Dónde está cada cosa

| Tema | Lugar |
|---|---|
| Catálogo que ve el cliente (precio, stock, descripción) | `app/data/products.ts` |
| Tipo de producto y slugs | `app/types/product.ts`, `app/lib/slugify.ts`, `app/lib/validate-products.ts` |
| Checkout y confirmación de pago | `app/api/checkout/route.ts`, `app/api/webhook/mercadopago/route.ts` |
| Envíos | `lib/correoArgentino.ts` (API real), `lib/shipping.ts` (montos estimados de respaldo) |
| Pedidos | Supabase, tablas `Order` y `OrderItem` |
| Panel y acceso de administración | `app/admin/`, `app/api/admin/`, `lib/admin-session.ts`, `proxy.ts` |
| Ayuda y textos legales | `app/ayuda/`, `app/terminos/`, `app/privacidad/`, `app/cookies/` |
| SEO | `app/sitemap.ts`, `app/robots.ts`, metadata de cada página |

Para tener en cuenta:
- `prisma/seed.ts` es otra lista de productos, distinta del catálogo que ve el cliente.
- Los cambios de stock y precio del panel se guardan en el `localStorage` de ese navegador. No les llegan a los clientes.
- No hay tests automáticos.

## Reglas para todos

1. **Idioma:** español rioplatense, claro y sin relleno.
2. **Precios en dólares:** todo precio o monto que informes o propongas va en USD. El catálogo y Mercado Pago trabajan en pesos (ARS): para convertir, buscá la cotización del día e indicá valor, tipo de dólar y fecha. Si no la conseguís, pedila; no la inventes. No cambies la moneda del código salvo pedido expreso.
3. **No inventar:** costos, ventas, reseñas, plazos, garantías y características de productos salen de una fuente o se marcan como "falta el dato".
4. **Acciones que salen de la casa:** publicar en redes, mandar mails o mensajes, gastar plata, desplegar, y modificar o borrar datos reales requieren el OK previo del dueño. Hasta entonces, entregá borradores.
5. **Secretos y clientes:** no muestres claves, contenido de `.env` ni datos personales de clientes.
6. **Código:** antes de tocar Next.js, leé la guía que corresponda en `node_modules/next/dist/docs/` (si falta la carpeta, corré `npm ci`).
7. **Alcance:** hacé lo que te pidieron. Si encontrás otro problema, informalo sin arreglarlo.

## Cómo se entrega

Empezá por el resultado. Después: qué hiciste, archivos tocados, qué verificaste y qué no, y qué tiene que decidir el dueño.
