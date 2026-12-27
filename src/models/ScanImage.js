import mongoose from "mongoose";

const scanImageSchema = new mongoose.Schema({
  kind: { type: String, enum: ["image", "voice"], default: "image" },
  imageData: { type: Buffer, select: false },
  mimeType: { type: String, default: "" },
  size: { type: Number, default: 0 },
  filename: { type: String, default: "" },
  transcript: { type: String, default: "" },
  language: { type: String, default: "" },
  extracted: { type: mongoose.Schema.Types.Mixed, default: null },
  aiRaw: { type: mongoose.Schema.Types.Mixed, default: null },
  model: { type: String, default: "" },
  status: { type: String, enum: ["scanned", "confirmed", "discarded"], default: "scanned", index: true },
  loan: { type: mongoose.Schema.Types.ObjectId, ref: "Loan", default: null },
  transactionId: { type: String, default: "" },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", index: true },
}, { timestamps: true });

scanImageSchema.index({ createdAt: -1 });

export default mongoose.model("ScanImage", scanImageSchema);
