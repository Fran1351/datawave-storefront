import { Metadata } from "next";
import Link from "next/link";
import { CONTACT_EMAIL, WITHDRAWAL_MAILTO, WITHDRAWAL_SUBJECT } from "@/lib/contact";

export const metadata: Metadata = {
  title: "Botón de arrepentimiento",
  description:
    "Cómo arrepentirte de una compra en DataWave dentro de los 10 días corridos, sin dar motivos y sin costo.",
  alternates: { canonical: "/arrepentimiento" },
};

export default function ArrepentimientoPage() {
  return (
    <main className="min-h-screen bg-zinc-950 text-white pt-32 pb-24 px-6 md:px-20">
      <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[500px] bg-gradient-to-tr from-sky-500/10 via-blue-600/5 to-blue-700/10 blur-[140px] pointer-events-none -z-10 rounded-full" />

      <article className="max-w-3xl mx-auto">
        <p className="text-xs font-bold text-sky-300 uppercase tracking-widest">Legal</p>
        <h1 className="text-4xl md:text-5xl font-black mt-2 mb-8">Botón de arrepentimiento</h1>

        <div className="space-y-8 text-zinc-400 leading-relaxed text-sm md:text-base">
          <p>
            Si compraste por la web o a distancia, podés arrepentirte dentro de los 10 días corridos
            desde que recibiste el producto, sin dar motivos y sin costo. También podés hacerlo antes
            de recibirlo.
          </p>

          <a
            href={WITHDRAWAL_MAILTO}
            className="inline-block text-center bg-gradient-to-r from-sky-300 to-blue-600 text-black font-extrabold px-8 py-4 rounded-full text-sm hover:shadow-[0_0_30px_rgba(56,189,248,0.5)] transition duration-300"
          >
            Quiero arrepentirme de mi compra
          </a>

          <p>
            Se abre un email listo para enviar. Si no se abre, escribinos a{" "}
            <strong className="text-white select-all">{CONTACT_EMAIL}</strong> con el asunto
            &quot;{WITHDRAWAL_SUBJECT}&quot;. Contanos tu nombre y qué compraste. Si tenés el número de
            pedido, sumalo: nos ayuda a encontrarlo, pero no es obligatorio.
          </p>

          <section>
            <h2 className="text-xl font-bold text-white mb-3">Qué pasa después</h2>
            <ol className="list-decimal pl-5 space-y-2">
              <li>Dentro de las 24 horas te respondemos por email con un código de identificación.</li>
              <li>Coordinamos la devolución. La pagamos nosotros.</li>
              <li>
                Cuando recibimos el producto, te devolvemos todo lo que pagaste, incluido el envío.
              </li>
            </ol>
          </section>

          <p>
            No se aplica si ya usaste o consumiste el producto, ni en las demás excepciones de la ley.
            Si llegó fallado, mirá la{" "}
            <Link href="/terminos#garantia" className="text-sky-400 hover:underline">
              Garantía en los Términos y Condiciones
            </Link>
            .
          </p>
        </div>
      </article>
    </main>
  );
}
