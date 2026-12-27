import mongoose from "mongoose";
import crypto from "crypto";

const lineItemSchema = new mongoose.Schema({
  name: { type: String, required: true },
  qty: { type: Number, required: true, min: 1 },
  price: { type: Number, required: true, min: 0 },
}, { _id: false });

const historyEntrySchema = new mongoose.Schema({
  type: { type: String, enum: ["created", "add_items", "due_date_update"], required: true },
  date: { type: Date, default: Date.now },
  lineItems: { type: [lineItemSchema], default: [] },
  addedAmount: { type: Number, default: 0 },
  previousPrincipal: { type: Number },
  newPrincipal: { type: Number },
  previousDueDate: { type: Date },
  newDueDate: { type: Date },
  note: { type: String },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { _id: true });

const loanSchema = new mongoose.Schema({
  loanId: { type: String, unique: true, required: true }, // L-1001 (internal/admin only, never shown to customers)
  // Public transaction reference for the credit ledger (TXN-1001)
  transactionId: { type: String, unique: true, sparse: true, index: true },
  // Public receipt token for customer links — random, so customers never see the L-number.
  receiptToken: { type: String, unique: true, sparse: true, index: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true },
  items: { type: String, required: true }, // joined string for display
  lineItems: { type: [lineItemSchema], default: [] },
  principal: { type: Number, required: true, min: 0 },
  remaining: { type: Number, required: true, min: 0 },
  status: { type: String, enum: ["Pending","Overdue","Paid"], default: "Pending" },
  paymentStatus: { type: String, enum: ["Unpaid","Partially Paid","Paid"], default: "Unpaid" },
  dueDate: { type: Date, required: true },
  dueDateUnknown: { type: Boolean, default: false },
  // Business date of the credit (editable when confirmed from an AI scan)
  transactionDate: { type: Date, default: Date.now },
  source: { type: String, enum: ["manual","ai_image","ai_voice"], default: "manual", index: true },
  originalImage: { type: mongoose.Schema.Types.ObjectId, ref: "ScanImage", default: null },
  aiMeta: { type: mongoose.Schema.Types.Mixed, default: null },
  clientRequestId: { type: String, unique: true, sparse: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  lastOverdueNotifiedAt: { type: Date },
  lastReminderAt: { type: Date },
  history: { type: [historyEntrySchema], default: [] },
}, { timestamps: true });

loanSchema.pre("save", function(next){
  if (!this.receiptToken) {
    try { this.receiptToken = crypto.randomBytes(6).toString("base64url"); } catch {}
  }
  if (!this.transactionDate) this.transactionDate = this.createdAt || new Date();
  if (this.remaining === 0) this.paymentStatus = "Paid";
  else if (this.remaining < this.principal) this.paymentStatus = "Partially Paid";
  else this.paymentStatus = "Unpaid";
  if(this.remaining === 0) this.status = "Paid";
  else if(this.dueDate < new Date() && this.status !== "Paid") {
    // keep Overdue if already overdue, or set to Overdue if past due and not Paid
    if(this.status === "Pending" && this.dueDate < new Date()) this.status = "Overdue";
  }
  next();
});

export default mongoose.model("Loan", loanSchema);
