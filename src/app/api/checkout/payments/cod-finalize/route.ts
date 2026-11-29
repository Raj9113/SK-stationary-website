import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import Order from "@/models/Order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ ok: false, message: "Please log in to confirm your order." }, { status: 401 });
    let body: unknown;
    try { body = await request.json(); }
    catch { return NextResponse.json({ ok: false, message: "Invalid order request." }, { status: 400 }); }
    const orderNumber = body && typeof body === "object" && !Array.isArray(body) && typeof (body as Record<string, unknown>).orderNumber === "string"
      ? (body as Record<string, unknown>).orderNumber as string
      : "";
    if (!/^SK-[A-Z0-9-]{8,40}$/.test(orderNumber)) return NextResponse.json({ ok: false, message: "Invalid order number." }, { status: 400 });

    const userId = new mongoose.Types.ObjectId(String(user._id));
    const filter = { orderNumber, userId, paymentMethod: "cod" as const };
    const confirmed = await Order.findOneAndUpdate(
      { ...filter, status: "Pending" as const, paymentStatus: "Pending" as const },
      { $set: { status: "Confirmed", paymentStatus: "Due" } },
      { new: true }
    ).select("orderNumber status paymentStatus paymentMethod totalAmount currency").lean();
    if (confirmed) return NextResponse.json({ ok: true, order: confirmed, replayed: false });

    const existing = await Order.findOne(filter).select("orderNumber status paymentStatus paymentMethod totalAmount currency").lean();
    if (existing?.status === "Confirmed" && existing.paymentStatus === "Due") {
      return NextResponse.json({ ok: true, order: existing, replayed: true });
    }
    if (!existing) return NextResponse.json({ ok: false, message: "Order not found." }, { status: 404 });
    return NextResponse.json({ ok: false, message: "This order cannot be confirmed for Cash on Delivery." }, { status: 409 });
  } catch (error) {
    console.error("COD order finalization failed:", error);
    return NextResponse.json({ ok: false, message: "Unable to confirm your order right now." }, { status: 503 });
  }
}

