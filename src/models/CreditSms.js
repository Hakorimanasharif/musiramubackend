import mongoose from "mongoose";

export const SMS_STATUSES = ["pending", "sent", "failed", "simulated", "skipped"];

const creditSmsSchema = new mongoose.Schema({
  dedupeKey: { type: String, required: true, unique: true },
  purpose: { type: String, enum: ["credit", "payment", "reminder", "manual"], required: true, index: true },
  to: { type: String, default: "" },
  message: { type: String, default: "" },
  language: { type: String, enum: ["en", "rw"], default: "en" },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", index: true },
  loan: { type: mongoose.Schema.Types.ObjectId, ref: "Loan", index: true },
  payment: { type: mongoose.Schema.Types.ObjectId, ref: "Payment" },
  status: { type: String, enum: SMS_STATUSES, default: "pending", index: true },
  provider: { type: String, default: "" },
  providerMessageId: { type: String, default: "" },
  error: { type: String, default: "" },
  attempts: { type: Number, default: 0 },
  lastAttemptAt: { type: Date, default: null },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

creditSmsSchema.index({ loan: 1, purpose: 1, createdAt: -1 });
creditSmsSchema.index({ createdAt: -1 });

export default mongoose.model("CreditSms", creditSmsSchema);
