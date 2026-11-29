import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth";
import { validateCheckoutPayload } from "@/lib/checkout-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return NextResponse.json({ ok: false, message: "Please log in to validate checkout." }, { status: 401 });

    let body: unknown;
    try { body = await request.json(); }
    catch { return NextResponse.json({ ok: false, message: "Invalid checkout request." }, { status: 400 }); }

    const validation = await validateCheckoutPayload(body, user);
    if (!validation.ok) return NextResponse.json(validation, { status: validation.status });
    return NextResponse.json(validation);
  } catch (error) {
    console.error("Checkout validation failed:", error);
    return NextResponse.json({ ok: false, message: "Unable to validate checkout right now." }, { status: 503 });
  }
}
