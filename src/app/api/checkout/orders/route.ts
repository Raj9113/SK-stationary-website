import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { validateCheckoutPayload } from "@/lib/checkout-validation";
import Order from "@/models/Order";
import Product from "@/models/Product";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

class StockChangedError extends Error {
  constructor(readonly unavailable: Array<{ id: string; name?: string; message: string }>) {
    super("Stock changed while your order was being created.");
  }
}

function duplicateKey(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
}

function text(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function fingerprintPayload(body: Record<string, unknown>) {
  const customer = body.customer && typeof body.customer === "object" && !Array.isArray(body.customer)
    ? body.customer as Record<string, unknown>
    : {};
  const address = body.address && typeof body.address === "object" && !Array.isArray(body.address)
    ? body.address as Record<string, unknown>
    : {};
  const addressKey = typeof address.id === "string"
    ? { id: address.id.trim() }
    : {
        label: text(address.label || "Other", 40), line1: text(address.line1, 160),
        line2: text(address.line2, 160), locality: text(address.locality, 100),
        city: text(address.city, 80), state: text(address.state, 80),
        postalCode: text(address.postalCode, 12), country: text(address.country || "India", 80),
      };
  const items = Array.isArray(body.items)
    ? body.items.map((item: unknown) => {
        const line = item && typeof item === "object" ? item as Record<string, unknown> : {};
        return { id: typeof line.id === "string" ? line.id.toLowerCase() : "", quantity: line.quantity };
      }).sort((left, right) => left.id.localeCompare(right.id))
    : body.items;
  return createHash("sha256").update(JSON.stringify({
    items,
    customer: {
      name: text(customer.name, 100), email: text(customer.email, 254).toLowerCase(), mobile: text(customer.mobile, 20),
    },
    address: addressKey,
    paymentMethod: body.paymentMethod,
    notes: text(body.notes, 300),
  })).digest("hex");
}

function responseFor(order: { orderNumber: string; status: string; paymentStatus: string; paymentMethod: string; totalAmount: number }, replayed: boolean, status = 201) {
  return NextResponse.json({
    ok: true,
    replayed,
    order: {
      orderNumber: order.orderNumber,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      currency: "INR",
      totalAmount: order.totalAmount,
    },
  }, { status });
}

export async function POST(request: Request) {
  let idempotencyKey = "";
  let requestFingerprint = "";
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ ok: false, message: "Please log in to place an order." }, { status: 401 });

    let body: unknown;
    try { body = await request.json(); }
    catch { return NextResponse.json({ ok: false, message: "Invalid order request." }, { status: 400 }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ ok: false, message: "Invalid order request." }, { status: 400 });
    }
    const requestBody = body as Record<string, unknown>;
    idempotencyKey = typeof requestBody.idempotencyKey === "string" ? requestBody.idempotencyKey : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      return NextResponse.json({ ok: false, message: "Invalid order request key. Please review checkout again." }, { status: 400 });
    }

    const userId = new mongoose.Types.ObjectId(String(user._id));
    requestFingerprint = fingerprintPayload(requestBody);
    const existing = await Order.findOne({ userId, idempotencyKey }).lean();
    if (existing) {
      if (existing.requestFingerprint !== requestFingerprint) {
        return NextResponse.json({ ok: false, message: "This checkout request was already used with different details. Review checkout again." }, { status: 409 });
      }
      return responseFor(existing, true, 200);
    }

    const validation = await validateCheckoutPayload(requestBody, user);
    if (!validation.ok) return NextResponse.json(validation, { status: validation.status });
    const quote = validation.quote;

    const now = new Date();
    const orderNumber = `SK-${now.toISOString().slice(0, 10).replaceAll("-", "")}-${randomBytes(6).toString("hex").toUpperCase()}`;
    const session = await mongoose.startSession();
    let createdOrder: { orderNumber: string; status: string; paymentStatus: string; paymentMethod: string; totalAmount: number } | null = null;
    try {
      await session.withTransaction(async () => {
        for (const item of quote.items) {
          const result = await Product.updateOne(
            { _id: item.id, status: "Active", stock: { $gte: item.quantity } },
            { $inc: { stock: -item.quantity } },
            { session }
          );
          if (result.modifiedCount !== 1) {
            const current = await Product.findById(item.id).select("name status stock").session(session).lean();
            throw new StockChangedError([{
              id: item.id,
              name: current?.name,
              message: !current || current.status !== "Active"
                ? "This product is no longer available."
                : `Only ${Math.max(0, Number(current.stock) || 0)} remain in stock.`,
            }]);
          }
        }

        const [order] = await Order.create([{
          orderNumber,
          userId,
          idempotencyKey,
          requestFingerprint,
          customer: quote.customer,
          address: quote.address,
          items: quote.items.map(item => ({
            productId: new mongoose.Types.ObjectId(item.id),
            sku: item.sku,
            name: item.name,
            quantity: item.quantity,
            unitAmount: item.unitAmount,
            lineAmount: item.lineAmount,
          })),
          currency: quote.currency,
          subtotalAmount: quote.subtotalAmount,
          deliveryAmount: quote.deliveryAmount,
          totalAmount: quote.totalAmount,
          paymentMethod: quote.paymentMethod,
          paymentStatus: "Pending",
          status: "Pending",
          notes: quote.notes,
        }], { session });
        createdOrder = order;
      });
    } finally {
      await session.endSession();
    }

    if (!createdOrder) throw new Error("The order transaction completed without an order.");
    return responseFor(createdOrder, false, 201);
  } catch (error) {
    if (error instanceof StockChangedError) {
      return NextResponse.json({ ok: false, message: error.message, unavailable: error.unavailable }, { status: 409 });
    }
    if (duplicateKey(error)) {
      try {
        const user = await getAuthenticatedUser();
        if (user && idempotencyKey) {
          const existing = await Order.findOne({ userId: user._id, idempotencyKey }).lean();
          if (existing?.requestFingerprint === requestFingerprint) return responseFor(existing, true, 200);
          if (existing) return NextResponse.json({ ok: false, message: "This checkout request was already used with different details. Review checkout again." }, { status: 409 });
        }
      } catch {
        // Return a generic order error when the winning concurrent request cannot be read back.
      }
      return NextResponse.json({ ok: false, message: "An order with this request key already exists." }, { status: 409 });
    }
    console.error("Order creation failed:", error);
    return NextResponse.json({ ok: false, message: "Unable to place your order right now." }, { status: 503 });
  }
}
