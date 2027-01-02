import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase-admin";
import {
  cancelledMark,
  cancelledOnPurpose,
  cancelOrder,
  claim,
  moveWithStock,
  notifyUncertainStock,
  readOrder,
  realPaymentId,
  settledPaymentId,
} from "@/lib/orders";

export async function GET() {
  try {
    const supabase = createAdminClient();

    const { data: orders, error: ordersError } = await supabase
      .from("Order")
      .select("*")
      .order("updatedAt", { ascending: false });

    if (ordersError) {
      console.error("Error al traer pedidos:", ordersError);
      return NextResponse.json({ error: "No se pudieron obtener los pedidos" }, { status: 500 });
    }

    const orderIds = (orders ?? []).map((o) => o.id);

    const { data: items, error: itemsError } = await supabase
      .from("OrderItem")
      .select("*")
      .in("orderId", orderIds.length > 0 ? orderIds : ["__none__"]);

    if (itemsError) {
      console.error("Error al traer items de pedidos:", itemsError);
      return NextResponse.json({ error: "No se pudieron obtener los items" }, { status: 500 });
    }

    const ordersWithItems = (orders ?? []).map((order) => ({
      ...order,
      items: (items ?? []).filter((item) => item.orderId === order.id),
    }));

    return NextResponse.json({ orders: ordersWithItems });
  } catch (error) {
    console.error("Error inesperado al traer pedidos:", error);
    return NextResponse.json({ error: "Error interno" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const { orderId, status } = await request.json();

    if (!orderId || !status) {
      return NextResponse.json({ error: "Faltan orderId o status" }, { status: 400 });
    }

    const validStatuses = ["PENDING", "PAID", "CANCELLED"];
    if (!validStatuses.includes(status)) {
      return NextResponse.json({ error: "Estado inválido" }, { status: 400 });
    }

    const supabase = createAdminClient();
    const { order, interrupted } = await readOrder(supabase, String(orderId));

    if (!order) {
      return NextResponse.json({ error: "No existe ese pedido" }, { status: 404 });
    }
    if (order.status === "SHIPPED") {
      return NextResponse.json(
        { error: "El pedido ya figura como enviado: no se puede cambiar desde acá." },
        { status: 409 }
      );
    }

    const paymentId = realPaymentId(order);

    if (interrupted === "stock" || interrupted === "revisar") {
      await claim(supabase, order, { paymentId: settledPaymentId(order) });
      return NextResponse.json(
        {
          error:
            "Un cambio anterior de este pedido se cortó a mitad de camino y su stock puede estar mal. Revisalo y después volvé a cambiar el estado.",
        },
        { status: 409 }
      );
    }

    const changed = NextResponse.json(
      { error: "El pedido cambió mientras lo actualizabas. Fijate cómo quedó y volvé a intentar." },
      { status: 409 }
    );
    const notMoved = NextResponse.json(
      { error: "No se pudo mover el stock, así que el pedido quedó como estaba. Intentá de nuevo." },
      { status: 500 }
    );
    const uncertain = NextResponse.json(
      { error: "El estado se cambió, pero no pudimos confirmar el stock. Revisá el de estos productos." },
      { status: 500 }
    );

    if (order.status === status) {
      // Ya lo había cancelado un rechazo: dejamos asentado que ahora es a propósito
      if (status === "CANCELLED" && !cancelledOnPurpose(order)) {
        const marked = await claim(supabase, order, { paymentId: cancelledMark("panel", paymentId) });
        if (!marked) return changed;
      }
      return NextResponse.json({ success: true });
    }

    // Cancelar devuelve el stock. La marca evita que un pago posterior lo reactive solo
    if (status === "CANCELLED") {
      const result = await cancelOrder(supabase, order, cancelledMark("panel", paymentId));
      if (result === null) return changed;
      if (result === "rejected") return notMoved;
      if (result === "unknown") return uncertain;
      return NextResponse.json({ success: true });
    }

    // Reactivar un cancelado lo vuelve a descontar
    if (order.status === "CANCELLED") {
      const moved = await moveWithStock(supabase, order, status, paymentId);
      if (!moved) return changed;
      if (moved.result === "rejected") return notMoved;
      if (moved.result === "insufficient") {
        await claim(supabase, moved.order, { status: "CANCELLED", paymentId: order.paymentId });
        return NextResponse.json(
          { error: "No hay stock suficiente para reactivar el pedido. Sigue cancelado." },
          { status: 409 }
        );
      }
      if (moved.result === "unknown") await notifyUncertainStock(order.id);
      await claim(supabase, moved.order, { paymentId });
      return moved.result === "ok" ? NextResponse.json({ success: true }) : uncertain;
    }

    // Entre pendiente y pagado el stock no cambia
    if (!(await claim(supabase, order, { status, paymentId }))) return changed;
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error inesperado al actualizar pedido:", error);
    return NextResponse.json({ error: "No se pudo actualizar el pedido" }, { status: 500 });
  }
}
