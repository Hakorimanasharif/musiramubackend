import mongoose from "mongoose";

const shopProfileSchema = new mongoose.Schema({
  shopName: { type: String, default: "IHAHIRONYARYO LTD" },
  currency: { type: String, default: "RWF" },
  phone: { type: String, default: "0788609341" },
  // Dedicated admin SMS alert number — when set, admin SMS goes here
  // instead of `phone`, without changing the public shop contact.
  smsPhone: { type: String, default: "" },
  email: { type: String, default: "hakorimanasharif12@gmail.com" },
  // Default language for customer SMS confirmations and reminders.
  smsLanguage: { type: String, enum: ["en", "rw"], default: "rw" },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", unique: true },
  notifications: {
    smsOnLoan: { type: Boolean, default: true },
    smsOnPayment: { type: Boolean, default: true },
    smsOnOverdue: { type: Boolean, default: true },
    smsOnCustomer: { type: Boolean, default: true },
    smsOnAddItems: { type: Boolean, default: true },
    emailOnLoan: { type: Boolean, default: true },
  },
}, { timestamps: true });

export default mongoose.model("ShopProfile", shopProfileSchema);
