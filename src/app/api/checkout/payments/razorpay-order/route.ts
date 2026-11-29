import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { createRazorpayOrder, getRazorpayCredentials } from "@/lib/razorpay";
import Order from "@/models/Order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ ok: false, message: "Please log in to continue." }, { status: 401 });
    const credentials = getRazorpayCredentials();
    if (!credentials) return NextResponse.json({ ok: false, message: "Online payments are not configured yet." }, { status: 503 });

    let body: unknown;
    try { body = await request.json(); }
    catch { return NextResponse.json({ ok: false, message: "Invalid payment request." }, { status: 400 }); }
    const orderNumber = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).orderNumber
      : undefined;
    if (typeof orderNumber !== "string" || !/^SK-[A-Z0-9-]{8,40}$/.test(orderNumber)) {
      return NextResponse.json({ ok: false, message: "Invalid order number." }, { status: 400 });
    }

    const userId = new mongoose.Types.ObjectId(String(user._id));
    const order = await Order.findOne({ orderNumber, userId }).select("orderNumber totalAmount currency paymentMethod paymentStatus status razorpayOrderId");
    if (!order) return NextResponse.json({ ok: false, message: "Order not found." }, { status: 404 });
    if (order.paymentMethod !== "razorpay") return NextResponse.json({ ok: false, message: "This order does not use online payment." }, { status: 409 });
    if (order.status !== "Pending" || order.paymentStatus !== "Pending") {
      return NextResponse.json({ ok: false, message: "This order is no longer awaiting payment." }, { status: 409 });
    }
    if (order.totalAmount < 100) return NextResponse.json({ ok: false, message: "Online payments require a minimum order of ₹1.00." }, { status: 400 });

    if (order.razorpayOrderId && order.razorpayOrderId !== "creating") {
      return NextResponse.json({ ok: true, keyId: credentials.keyId, razorpayOrder: { id: order.razorpayOrderId, amount: order.totalAmount, currency: order.currency } });
    }
    if (order.razorpayOrderId === "creating") {
      return NextResponse.json({ ok: false, message: "Payment setup is already in progress. Please retry in a moment." }, { status: 409 });
    }

    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, status: "Pending", paymentStatus: "Pending", razorpayOrderId: { $exists: false } },
      { $set: { razorpayOrderId: "creating" } },
      { new: true }
    );
    if (!claimed) return NextResponse.json({ ok: false, message: "Payment setup is already in progress. Please retry in a moment." }, { status: 409 });

    try {
      const paymentOrder = await createRazorpayOrder({
        amount: order.totalAmount,
        currency: order.currency,
        receipt: order.orderNumber,
      });
      if (paymentOrder.amount !== order.totalAmount || paymentOrder.currency !== order.currency || paymentOrder.receipt !== order.orderNumber) {
        throw new Error("Razorpay returned mismatched order details.");
      }
      await Order.updateOne({ _id: order._id, razorpayOrderId: "creating" }, { $set: { razorpayOrderId: paymentOrder.id } });
      return NextResponse.json({ ok: true, keyId: credentials.keyId, razorpayOrder: { id: paymentOrder.id, amount: paymentOrder.amount, currency: paymentOrder.currency } });
    } catch (error) {
      await Order.updateOne({ _id: order._id, razorpayOrderId: "creating" }, { $unset: { razorpayOrderId: 1 } });
      console.error("Razorpay order creation failed:", error);
      return NextResponse.json({ ok: false, message: "Unable to start online payment. Please try again." }, { status: 502 });
    }
  } catch (error) {
    console.error("Razorpay order setup failed:", error);
    return NextResponse.json({ ok: false, message: "Unable to start online payment right now." }, { status: 503 });
  }
}

