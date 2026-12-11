import mongoose, { Schema, type Model } from "mongoose";

export type OrderPaymentMethod = "cod" | "razorpay";
export type OrderStatus = "Pending" | "Confirmed" | "Cancelled" | "Fulfilled";
export type PaymentStatus = "Pending" | "Due" | "Paid" | "Failed" | "Refunded";

export interface OrderItemRecord {
  productId: mongoose.Types.ObjectId;
  sku: string;
  name: string;
  quantity: number;
  unitAmount: number;
  lineAmount: number;
}

export interface OrderRecord {
  orderNumber: string;
  userId: mongoose.Types.ObjectId;
  idempotencyKey: string;
  requestFingerprint: string;
  customer: { name: string; email: string; mobile: string };
  address: {
    label: string; line1: string; line2: string; locality: string;
    city: string; state: string; postalCode: string; country: string;
  };
  items: OrderItemRecord[];
  currency: "INR";
  subtotalAmount: number;
  deliveryAmount: number | null;
  totalAmount: number;
  paymentMethod: OrderPaymentMethod;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  paymentStatus: PaymentStatus;
  status: OrderStatus;
  notes: string;
  createdAt?: Date;
  updatedAt?: Date;
}

const OrderItemSchema = new Schema<OrderItemRecord>({
  productId: { type: Schema.Types.ObjectId, required: true, ref: "Product" },
  sku: { type: String, required: true, trim: true, maxlength: 64 },
  name: { type: String, required: true, trim: true, maxlength: 160 },
  quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
  unitAmount: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  lineAmount: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
}, { _id: false });

const OrderSchema = new Schema<OrderRecord>({
  orderNumber: { type: String, required: true, unique: true, index: true, maxlength: 40 },
  userId: { type: Schema.Types.ObjectId, required: true, ref: "User", index: true },
  idempotencyKey: { type: String, required: true, maxlength: 64 },
  requestFingerprint: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  customer: {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    mobile: { type: String, required: true, trim: true, maxlength: 20 },
  },
  address: {
    label: { type: String, trim: true, maxlength: 40, default: "Other" },
    line1: { type: String, required: true, trim: true, maxlength: 160 },
    line2: { type: String, trim: true, maxlength: 160, default: "" },
    locality: { type: String, trim: true, maxlength: 100, default: "" },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    state: { type: String, required: true, trim: true, maxlength: 80 },
    postalCode: { type: String, required: true, trim: true, maxlength: 12 },
    country: { type: String, required: true, trim: true, maxlength: 80, default: "India" },
  },
  items: { type: [OrderItemSchema], required: true, validate: (items: OrderItemRecord[]) => items.length > 0 },
  currency: { type: String, required: true, enum: ["INR"], default: "INR" },
  subtotalAmount: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  deliveryAmount: { type: Number, default: null, min: 0, validate: (value: number | null) => value === null || Number.isSafeInteger(value) },
  totalAmount: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  paymentMethod: { type: String, required: true, enum: ["cod", "razorpay"] },
  razorpayOrderId: { type: String, trim: true, maxlength: 64 },
  razorpayPaymentId: { type: String, trim: true, maxlength: 64 },
  paymentStatus: { type: String, required: true, enum: ["Pending", "Due", "Paid", "Failed", "Refunded"], default: "Pending" },
  status: { type: String, required: true, enum: ["Pending", "Confirmed", "Cancelled", "Fulfilled"], default: "Pending" },
  notes: { type: String, maxlength: 300, default: "" },
}, { timestamps: true });

OrderSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true });
OrderSchema.index({ userId: 1, createdAt: -1 });

const Order: Model<OrderRecord> = (mongoose.models.Order as Model<OrderRecord>) || mongoose.model<OrderRecord>("Order", OrderSchema);

export default Order;

