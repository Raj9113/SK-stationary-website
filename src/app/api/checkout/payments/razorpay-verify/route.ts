import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { captureRazorpayPayment, fetchRazorpayPayment, getRazorpayCredentials, isValidRazorpaySignature } from "@/lib/razorpay";
import Order from "@/models/Order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function orderResponse(order: { orderNumber: string; status: string; paymentStatus: string; totalAmount: number }) {
  return { orderNumber: order.orderNumber, status: order.status, paymentStatus: order.paymentStatus, paymentMethod: "razorpay", currency: "INR", totalAmount: order.totalAmount };
}

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ ok: false, message: "Please log in to verify payment." }, { status: 401 });
    const credentials = getRazorpayCredentials();
    if (!credentials) return NextResponse.json({ ok: false, message: "Online payments are not configured." }, { status: 503 });

    let body: unknown;
    try { body = await request.json(); }
    catch { return NextResponse.json({ ok: false, message: "Invalid payment response." }, { status: 400 }); }
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const orderNumber = typeof input.orderNumber === "string" ? input.orderNumber : "";
    const gatewayOrderId = typeof input.razorpay_order_id === "string" ? input.razorpay_order_id : "";
    const paymentId = typeof input.razorpay_payment_id === "string" ? input.razorpay_payment_id : "";
    const signature = typeof input.razorpay_signature === "string" ? input.razorpay_signature : "";
    if (!/^SK-[A-Z0-9-]{8,40}$/.test(orderNumber) || !/^order_[A-Za-z0-9]+$/.test(gatewayOrderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) {
      return NextResponse.json({ ok: false, message: "Invalid payment response." }, { status: 400 });
    }

    const userId = new mongoose.Types.ObjectId(String(user._id));
    const order = await Order.findOne({ orderNumber, userId }).select("orderNumber totalAmount currency paymentMethod paymentStatus status razorpayOrderId razorpayPaymentId").lean();
    if (!order) return NextResponse.json({ ok: false, message: "Order not found." }, { status: 404 });
    if (order.paymentMethod !== "razorpay" || !order.razorpayOrderId || order.razorpayOrderId !== gatewayOrderId) {
      return NextResponse.json({ ok: false, message: "Payment does not match this order." }, { status: 409 });
    }
    if (!isValidRazorpaySignature(order.razorpayOrderId, paymentId, signature, credentials.keySecret)) {
      return NextResponse.json({ ok: false, message: "Payment signature could not be verified." }, { status: 400 });
    }
    if (order.paymentStatus === "Paid" && order.razorpayPaymentId === paymentId) {
      return NextResponse.json({ ok: true, order: orderResponse(order), replayed: true });
    }
    if (order.status !== "Pending" || order.paymentStatus !== "Pending") {
      return NextResponse.json({ ok: false, message: "This order is no longer awaiting payment." }, { status: 409 });
    }

    let payment = await fetchRazorpayPayment(paymentId);
    if (payment.order_id !== order.razorpayOrderId || payment.amount !== order.totalAmount || payment.currency !== order.currency) {
      return NextResponse.json({ ok: false, message: "Payment details do not match the order total." }, { status: 409 });
    }
    if (payment.status === "authorized") {
      try { payment = await captureRazorpayPayment(paymentId, order.totalAmount, order.currency); }
      catch {
        // Capture can race with auto-capture; re-fetch before deciding the payment did not complete.
        payment = await fetchRazorpayPayment(paymentId);
      }
    }
    if (payment.order_id !== order.razorpayOrderId || payment.amount !== order.totalAmount || payment.currency !== order.currency || payment.status !== "captured") {
      return NextResponse.json({ ok: false, message: "Payment has not been captured yet. Please contact the store before retrying." }, { status: 409 });
    }

    const confirmed = await Order.findOneAndUpdate(
      { _id: order._id, userId, paymentMethod: "razorpay", status: "Pending", paymentStatus: "Pending", razorpayOrderId: gatewayOrderId },
      { $set: { status: "Confirmed", paymentStatus: "Paid", razorpayPaymentId: paymentId } },
      { new: true }
    ).select("orderNumber status paymentStatus totalAmount").lean();
    if (confirmed) return NextResponse.json({ ok: true, order: orderResponse(confirmed), replayed: false });

    const current = await Order.findById(order._id).select("orderNumber status paymentStatus totalAmount razorpayPaymentId").lean();
    if (current?.paymentStatus === "Paid" && current.razorpayPaymentId === paymentId) {
      return NextResponse.json({ ok: true, order: orderResponse(current), replayed: true });
    }
    return NextResponse.json({ ok: false, message: "Payment was captured but the order could not be updated. Contact the store with your order number." }, { status: 503 });
  } catch (error) {
    console.error("Razorpay payment verification failed:", error);
    return NextResponse.json({ ok: false, message: "Unable to verify payment right now. Contact the store before retrying payment." }, { status: 503 });
  }
}

