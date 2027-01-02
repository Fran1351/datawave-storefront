import Link from "next/link";
import { CONTACT_EMAIL } from "@/lib/contact";

const emailLink = (
  <a href={`mailto:${CONTACT_EMAIL}`} className="text-sky-400 hover:underline">
    {CONTACT_EMAIL}
  </a>
);

export default function TerminosPage() {
  return (
    <main className="min-h-screen bg-zinc-950 text-white pt-32 pb-24 px-6 md:px-20">
      <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[500px] bg-gradient-to-tr from-sky-500/10 via-blue-600/5 to-blue-700/10 blur-[140px] pointer-events-none -z-10 rounded-full" />

      <article className="max-w-3xl mx-auto">
        <p className="text-xs font-bold text-sky-300 uppercase tracking-widest">Legal</p>
        <h1 className="text-4xl md:text-5xl font-black mt-2 mb-2">Términos y Condiciones</h1>
        <p className="text-sm text-zinc-500 mb-12">Última actualización: 2 de enero de 2027</p>

        <div className="space-y-8 text-zinc-400 leading-relaxed text-sm md:text-base">
          <section>
            <h2 className="text-xl font-bold text-white mb-3">1. Aceptación de los términos</h2>
            <p>
              Estos términos se aplican a las compras que hacés en DataWave, una tienda online de
              Argentina. Antes de confirmar tu compra, leelos. Si tenés dudas, escribinos a{" "}
              {emailLink}. Nada de lo que dice esta página limita los derechos que te da la ley como
              consumidor.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-bold text-white mb-3">2. Productos y precios</h2>
            <p>
              Los precios están en pesos argentinos (ARS) e incluyen los impuestos correspondientes,
              salvo que se indique lo contrario. El costo de envío se muestra aparte, antes de pagar.
              Podemos cambiar los precios, pero el cambio no afecta los pedidos que ya confirmaste. Si
              hay un error evidente en un precio, te avisamos y buscamos una solución con vos, sin
              afectar los derechos que te da la ley.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-bold text-white mb-3">3. Proceso de compra</h2>
            <p>
              Podés pagar con Mercado Pago, por transferencia o en efectivo al retirar en el local.
              Cuando registramos tu pedido te mandamos un email con el número y los pasos a seguir. Si
              pagás por transferencia, envianos el comprobante con el número de pedido. Si no recibimos
              el pago dentro de las 24 horas, el pedido se cancela y el stock se libera. Si no podemos
              entregarte un producto que ya pagaste, te avisamos y podés elegir entre esperar la
              entrega, recibir un producto equivalente o cancelar y recuperar todo lo que pagaste.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-bold text-white mb-3">4. Envíos</h2>
            <p>
              Hacemos envíos a todo el país por Correo Argentino. El costo se calcula con tu código
              postal y lo ves antes de pagar. Los plazos son estimados y pueden variar según la
              localidad. También podés retirar sin costo en el local pagando en efectivo: coordinamos
              el retiro por email.
            </p>
          </section>

          <section id="arrepentimiento" className="scroll-mt-36 space-y-3">
            <h2 className="text-xl font-bold text-white">5. Arrepentimiento y devoluciones</h2>
            <p className="border border-sky-400/40 bg-sky-500/5 rounded-2xl p-4 text-zinc-300">
              <strong className="text-white">
                Si compraste por la web o a distancia, podés arrepentirte dentro de los 10 días
                corridos, sin dar motivos y sin ningún costo.
              </strong>{" "}
              El plazo se cuenta desde que recibís el producto o desde que se celebra la compra, lo que
              ocurra último. Si vence en un día inhábil, se extiende hasta el siguiente día hábil.
            </p>
            <p>
              Para hacerlo, usá el{" "}
              <Link href="/arrepentimiento" className="text-sky-400 hover:underline">
                Botón de arrepentimiento
              </Link>{" "}
              o escribinos a {emailLink}. Dentro de las 24 horas te respondemos con un código para
              identificar tu pedido de arrepentimiento.
            </p>
            <p>
              El costo de la devolución lo pagamos nosotros. Coordinamos con vos el envío o la entrega
              en el local y te devolvemos todo lo que pagaste, incluido el envío original, cuando
              recibimos el producto.
            </p>
            <p>
              Podés abrir el paquete y revisar el producto. No hace falta que conserves el embalaje
              original, aunque te pedimos que lo mandes bien protegido. El arrepentimiento no se aplica
              si ya usaste o consumiste el producto, por ejemplo, un perfume del que ya usaste una
              parte o un vidrio templado que ya pegaste. Tampoco se aplica en las demás excepciones
              previstas por la ley.
            </p>
            <p>
              Si el producto llegó fallado o no es el que compraste, el reclamo es otro: podés hacerlo
              aunque lo hayas abierto o usado. Mirá la sección Garantía.
            </p>
          </section>

          <section id="garantia" className="scroll-mt-36 space-y-3">
            <h2 className="text-xl font-bold text-white">6. Garantía</h2>
            <p>
              Los productos nuevos tienen una garantía legal de 6 meses desde la entrega. Los iPhones
              usados o reacondicionados, lo único usado que vendemos, tienen una garantía legal de 3
              meses desde la entrega. Si el fabricante da un plazo mayor, vale ese plazo.
            </p>
            <p>
              La garantía cubre los defectos y las fallas de funcionamiento, aunque no se notaran al
              comprar. No cubre los daños causados por golpes, mal uso o desgaste normal.
            </p>
            <p>
              Para usarla, escribinos a {emailLink} o por los medios de la página de{" "}
              <Link href="/contacto" className="text-sky-400 hover:underline">
                Contacto
              </Link>
              . Contanos qué pasó y, si podés, mandá fotos y tu número de pedido. Si hay que trasladar
              el producto para repararlo, pagamos nosotros el flete y el seguro. El tiempo de
              reparación se suma al plazo de garantía.
            </p>
            <p>
              Si la reparación no deja el producto en condiciones, podés pedir otro igual, la
              devolución del dinero o una rebaja del precio, según lo que prevé la Ley 24.240.
            </p>
            <p>
              La garantía de 6 meses no se aplica a productos que se consumen con el uso, como los
              perfumes. Igual, si llegan fallados o no son lo que compraste, escribinos y lo
              resolvemos.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-bold text-white mb-3">7. Responsabilidad</h2>
            <p>
              Respondemos por los productos que vendemos y por su entrega, según la ley. Si tu pedido
              se demora, se pierde o llega dañado, escribinos: nosotros hacemos el reclamo ante el
              correo y te damos una solución.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-bold text-white mb-3">8. Modificaciones</h2>
            <p>
              Podemos actualizar estos términos. Los cambios valen para las compras nuevas: a tu
              pedido se le aplica la versión publicada cuando lo hiciste.
            </p>
          </section>
        </div>
      </article>
    </main>
  );
}
