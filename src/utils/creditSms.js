import CreditSms from "../models/CreditSms.js";
import Customer from "../models/Customer.js";
import Loan from "../models/Loan.js";
import ShopProfile from "../models/ShopProfile.js";
import { sendSMS } from "./sms.js";
import { normalizePhone } from "./creditValidation.js";
import { logAudit } from "./audit.js";

export const resolveSmsLanguage = (language, shopLanguage) => {
  if (language === "en" || language === "rw") return language;
  return shopLanguage === "en" ? "en" : "rw";
};

const formatAmount = (value, currency = "RWF") =>
  `${new Intl.NumberFormat("en-RW").format(Number(value) || 0)} ${currency}`;

const formatShortDate = (value) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const d = String(date.getUTCDate()).padStart(2, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${d}/${m}/${date.getUTCFullYear()}`;
};

const firstNameOf = (customer) => {
  if (!customer) return "Customer";
  return String(customer.firstName || customer.name || "Customer").trim().split(/\s+/)[0] || "Customer";
};

export const buildCreditSmsMessage = ({
  purpose = "credit",
  language = "en",
  customer,
  amount = 0,
  outstanding = 0,
  dueDate = null,
  overdue = false,
  currency = "RWF",
  shopName = "",
} = {}) => {
  const name = firstNameOf(customer);
  const amt = formatAmount(amount, currency);
  const out = formatAmount(outstanding, currency);
  const due = formatShortDate(dueDate);
  const rw = language === "rw";
  let message;
  if (purpose === "payment") {
    message = rw
      ? `Muraho ${name}, twakiriye kwishyura ${amt}. Asigaye: ${out}. Murakoze.`
      : `Dear ${name}, we have received your payment of ${amt}. Remaining balance: ${out}. Thank you.`;
  } else if (purpose === "reminder") {
    message = rw
      ? `Muraho ${name}, kwibutsa: asigaye ${out}, ${overdue ? "cyarangiye igihe kuwa" : "kigomba kwishyurwa"} ${due || "vuba"}. Murakoze.`
      : `Dear ${name}, reminder: outstanding balance ${out} is ${overdue ? "overdue (was due" : "due"} ${due || "soon"}${overdue ? ")" : ""}. Please pay soon. Thank you.`;
  } else {
    const duePartRw = due ? ` Igihe cyo kwishyura: ${due}.` : "";
    const duePartEn = due ? ` Due: ${due}.` : "";
    message = rw
      ? `Muraho ${name}, umwenda wa ${amt} wanditswe. Asigaye: ${out}.${duePartRw} Murakoze.`
      : `Dear ${name}, credit of ${amt} recorded. Outstanding balance: ${out}.${duePartEn} Thank you.`;
  }
  if (shopName && language !== "rw") {
    const withShop = `${message} - ${shopName}`;
    if (withShop.length <= 160) message = withShop;
  }
  return message.slice(0, 160);
};

export const serializeCreditSms = (record) => {
  if (!record) return null;
  const obj = typeof record.toObject === "function" ? record.toObject() : record;
  return {
    _id: obj._id || obj.id || null,
    dedupeKey: obj.dedupeKey || "",
    purpose: obj.purpose || "",
    to: obj.to || "",
    message: obj.message || "",
    language: obj.language || "",
    status: obj.status || "",
    provider: obj.provider || "",
    providerMessageId: obj.providerMessageId || "",
    error: obj.error || "",
    attempts: obj.attempts || 0,
    lastAttemptAt: obj.lastAttemptAt || null,
    loan: obj.loan || null,
    customer: obj.customer || null,
    createdAt: obj.createdAt || null,
  };
};

export const computeCustomerOutstanding = async (customerId) => {
  if (!customerId) return 0;
  const loans = await Loan.find({ customer: customerId, remaining: { $gt: 0 } }).select("remaining").lean();
  return Math.round(loans.reduce((sum, loan) => sum + (Number(loan.remaining) || 0), 0) * 100) / 100;
};

const extractProviderMessageId = (result) => {
  const first = result?.results?.[0];
  const data = first?.data || result?.data || {};
  return String(
    data.request_id ?? data.message_id ?? data.messageId ?? data.id ??
    data.data?.request_id ?? data.data?.message_id ?? data.data?.id ?? first?.messageId ?? ""
  );
};

/**
 * Send a transactional SMS exactly once per dedupeKey and record its delivery state.
 * A duplicate key (even a previously failed one) is NOT re-sent; manual resend
 * uses a fresh key via resendCreditSms().
 */
export const sendCreditSmsOnce = async ({
  purpose = "credit",
  dedupeKey,
  customer = null,
  loan = null,
  payment = null,
  language,
  message,
  amount,
  overdue = false,
  actor = null,
  shop = null,
} = {}) => {
  if (!dedupeKey) throw new Error("dedupeKey is required");
  let customerDoc = customer;
  if (customer && !customer.firstName && !customer.name) {
    const customerId = customer._id || customer.id;
    if (customerId) customerDoc = await Customer.findById(customerId).lean();
  }
  const customerId = customerDoc?._id || customerDoc?.id || null;
  const shopDoc = shop || (await ShopProfile.findOne().lean()) || {};
  const lang = resolveSmsLanguage(language, shopDoc.smsLanguage);
  const currency = shopDoc.currency || "RWF";
  const loanDoc = loan?._id || loan?.loanId || loan?.transactionId ? loan : null;
  const loanId = loanDoc?._id || null;

  const existing = await CreditSms.findOne({ dedupeKey });
  if (existing) return { record: existing, duplicate: true };

  const phone10 = normalizePhone(customerDoc?.phone);
  const to = phone10 ? `+250${phone10.slice(1)}` : "";
  const outstanding = customerId ? await computeCustomerOutstanding(customerId) : 0;
  const resolvedAmount = Number(amount ?? (purpose === "payment" ? payment?.amount : loanDoc?.remaining ?? loanDoc?.principal) ?? 0) || 0;
  const resolvedMessage = message
    ? String(message).slice(0, 160)
    : buildCreditSmsMessage({
        purpose, language: lang, customer: customerDoc, amount: resolvedAmount, outstanding,
        dueDate: loanDoc?.dueDate || null, overdue, currency, shopName: shopDoc.shopName || "",
      });

  let record;
  try {
    record = await CreditSms.create({
      dedupeKey,
      purpose,
      to,
      message: resolvedMessage,
      language: lang,
      customer: customerId,
      loan: loanId,
      payment: payment?._id || payment || null,
      status: "pending",
      createdBy: actor?._id || actor || null,
    });
  } catch (error) {
    if (error.code === 11000) {
      const raced = await CreditSms.findOne({ dedupeKey });
      if (raced) return { record: raced, duplicate: true };
    }
    throw error;
  }

  if (!to) {
    record.status = "skipped";
    record.error = "No valid phone number";
    record.attempts = 1;
    record.lastAttemptAt = new Date();
    await record.save();
    await logAudit({
      actor, action: "sms.skipped", entityType: "CreditSms", entityId: record._id,
      details: { purpose, dedupeKey, reason: "No valid phone number", loan: loanDoc?.loanId || null, transactionId: loanDoc?.transactionId || null },
    });
    return { record, duplicate: false };
  }

  record.attempts += 1;
  record.lastAttemptAt = new Date();
  await record.save();

  let result;
  try {
    const smsType = purpose === "payment" ? "payment" : purpose === "reminder" ? "reminder" : "loan";
    result = await sendSMS({ to: record.to, message: resolvedMessage, type: smsType, loan: loanId, customer: customerId });
  } catch (error) {
    result = { success: false, error: error.message };
  }

  if (result?.success) {
    record.status = "sent";
    record.provider = result.provider || "";
    record.providerMessageId = extractProviderMessageId(result);
    record.error = "";
  } else if (result?.simulated) {
    record.status = "simulated";
    record.provider = "simulated";
    record.error = "";
  } else {
    record.status = "failed";
    record.provider = result?.provider || "";
    record.error = String(result?.error || "SMS send failed").slice(0, 300);
  }
  await record.save();
  await logAudit({
    actor,
    action: record.status === "failed" ? "sms.failed" : record.status === "simulated" ? "sms.simulated" : "sms.sent",
    entityType: "CreditSms",
    entityId: record._id,
    details: {
      purpose, dedupeKey, to: record.to, provider: record.provider, language: record.language,
      loan: loanDoc?.loanId || null, transactionId: loanDoc?.transactionId || null, error: record.error || undefined,
    },
  });
  return { record, duplicate: false, result };
};

export const creditDedupeKey = (loan) => `credit:${loan?.transactionId || loan?.loanId || loan?._id}`;
export const paymentDedupeKey = (payment) => `payment:${payment?._id || payment?.id || payment}`;
export const reminderDedupeKey = (loan, date = new Date()) =>
  `reminder:${loan?.loanId || loan?._id || loan}:${new Date(date).toISOString().slice(0, 10)}`;

export const sendCreditSmsForLoan = async ({ loan, customer, language, actor, shop = null }) =>
  sendCreditSmsOnce({
    purpose: "credit",
    dedupeKey: creditDedupeKey(loan),
    customer: customer || loan?.customer,
    loan,
    language,
    actor,
    shop,
  });

export const resendCreditSms = async ({ loan, customer, purpose = "credit", language, actor, shop = null }) => {
  const base = purpose === "payment"
    ? (loan?.payment ? paymentDedupeKey(loan.payment) : `payment:${loan?.loanId}`)
    : creditDedupeKey(loan);
  const count = await CreditSms.countDocuments({ loan: loan?._id || loan, purpose });
  const dedupeKey = `${base}:resend:${count}:${Date.now()}`;
  return sendCreditSmsOnce({
    purpose,
    dedupeKey,
    customer: customer || loan?.customer,
    loan,
    language,
    actor,
    shop,
  });
};
