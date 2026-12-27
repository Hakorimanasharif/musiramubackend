import mongoose from "mongoose";
import ScanImage from "../models/ScanImage.js";
import Customer from "../models/Customer.js";
import Loan from "../models/Loan.js";
import Log from "../models/Log.js";
import Counter from "../models/Counter.js";
import CreditSms from "../models/CreditSms.js";
import ShopProfile from "../models/ShopProfile.js";
import { AiError, extractCreditFromImage, extractCreditFromVoice } from "../utils/ai.js";
import { cleanString, validateAndNormalizeConfirm, validateImagePayload } from "../utils/creditValidation.js";
import { creditDedupeKey, resendCreditSms, sendCreditSmsOnce, serializeCreditSms } from "../utils/creditSms.js";
import { notifyShopOwner } from "../utils/shopNotifier.js";
import { logAudit, auditFromReq } from "../utils/audit.js";

const generateLoanId = async () => {
  const counter = await Counter.findOneAndUpdate({ _id: "loanId" }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `L-${counter.seq}`;
};

const generateTransactionId = async () => {
  const counter = await Counter.findOneAndUpdate({ _id: "transactionId" }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `TXN-${counter.seq}`;
};

const serializeScan = (scan) => {
  if (!scan) return null;
  const obj = typeof scan.toObject === "function" ? scan.toObject() : scan;
  return {
    id: obj._id,
    _id: obj._id,
    kind: obj.kind,
    filename: obj.filename || "",
    mimeType: obj.mimeType || "",
    size: obj.size || 0,
    transcript: obj.transcript || "",
    language: obj.language || "",
    extracted: obj.extracted || null,
    model: obj.model || "",
    status: obj.status,
    loan: obj.loan || null,
    transactionId: obj.transactionId || "",
    hasImage: obj.kind === "image",
    createdAt: obj.createdAt || null,
  };
};

const getShop = async () => (await ShopProfile.findOne().lean()) || { currency: "RWF", smsLanguage: "rw", shopName: "" };

const handleAiError = (res, error) => {
  if (error instanceof AiError) return res.status(error.status).json({ message: error.message, code: error.code });
  console.error("AI request failed:", error.name, error.message);
  return res.status(500).json({ message: "AI request failed. Please try again.", code: "AI_FAILED" });
};

export const scanCreditImage = async (req, res) => {
  try {
    const payload = validateImagePayload(req.body);
    if (payload.error) return res.status(400).json({ message: payload.error, code: "INVALID_IMAGE" });
    const shop = await getShop();
    const { extracted, raw, model } = await extractCreditFromImage({
      buffer: payload.buffer,
      mimeType: payload.mimeType,
      currency: shop.currency || "RWF",
    });
    const scan = await ScanImage.create({
      kind: "image",
      imageData: payload.buffer,
      mimeType: payload.mimeType,
      size: payload.size,
      filename: payload.filename,
      extracted,
      aiRaw: raw,
      model,
      status: "scanned",
      createdBy: req.user._id,
    });
    await auditFromReq(req, {
      action: "ai.scan",
      entityType: "ScanImage",
      entityId: scan._id,
      details: {
        kind: "image", filename: payload.filename, size: payload.size, model,
        customerName: extracted.customer_name, itemCount: extracted.items.length,
        grandTotal: extracted.grand_total, warnings: extracted.warnings.length,
      },
    });
    res.status(201).json({ scan: serializeScan(scan), extracted });
  } catch (error) {
    handleAiError(res, error);
  }
};

export const extractCreditVoice = async (req, res) => {
  try {
    const transcript = cleanString(req.body?.transcript, 4000);
    if (transcript.length < 3) {
      return res.status(400).json({ message: "Speak or type what the customer took before extracting.", code: "INVALID_TRANSCRIPT" });
    }
    const spokenLanguage = cleanString(req.body?.language, 24);
    const shop = await getShop();
    const { extracted, raw, model } = await extractCreditFromVoice({
      transcript,
      language: spokenLanguage,
      currency: shop.currency || "RWF",
    });
    const scan = await ScanImage.create({
      kind: "voice",
      transcript,
      language: spokenLanguage,
      extracted,
      aiRaw: raw,
      model,
      status: "scanned",
      createdBy: req.user._id,
    });
    await auditFromReq(req, {
      action: "ai.voice",
      entityType: "ScanImage",
      entityId: scan._id,
      details: { kind: "voice", language: spokenLanguage, model, customerName: extracted.customer_name, itemCount: extracted.items.length, grandTotal: extracted.grand_total },
    });
    res.status(201).json({ scan: serializeScan(scan), extracted });
  } catch (error) {
    handleAiError(res, error);
  }
};

const returnExistingCredit = async (res, loan, scan, customerCreated = false) => {
  const duplicatedScan = scan ? { ...serializeScan(scan), loan: loan._id, status: "confirmed", transactionId: loan.transactionId || scan.transactionId || "" } : null;
  const latestSms = await CreditSms.findOne({ loan: loan._id, purpose: "credit" }).sort({ createdAt: -1 }).catch(() => null);
  return res.json({
    loan,
    customer: loan.customer,
    scan: duplicatedScan,
    customerCreated,
    sms: serializeCreditSms(latestSms),
    duplicate: true,
    alreadyProcessed: true,
  });
};

export const confirmCredit = async (req, res) => {
  try {
    const scanIdRaw = cleanString(req.body?.scanId, 80);
    let scan = null;
    if (scanIdRaw) {
      if (!mongoose.isValidObjectId(scanIdRaw)) return res.status(400).json({ message: "Invalid scan reference.", code: "INVALID_SCAN" });
      scan = await ScanImage.findById(scanIdRaw);
      if (!scan) return res.status(404).json({ message: "Scan not found. Please scan again.", code: "SCAN_NOT_FOUND" });
      if (scan.status === "discarded") return res.status(409).json({ message: "This scan was cancelled. Please scan again.", code: "SCAN_DISCARDED" });
      if (scan.status === "confirmed") {
        const existingLoan = scan.loan ? await Loan.findById(scan.loan).populate("customer") : null;
        if (existingLoan) return returnExistingCredit(res, existingLoan, scan, false);
        return res.status(409).json({ message: "This scan was already confirmed.", code: "SCAN_ALREADY_CONFIRMED" });
      }
    }

    const key = cleanString(req.body?.idempotencyKey, 128) || (scan ? `scan:${scan._id}` : "");
    if (key) {
      const existingLoan = await Loan.findOne({ clientRequestId: key }).populate("customer");
      if (existingLoan) {
        if (scan && scan.status !== "confirmed") {
          scan.status = "confirmed";
          scan.loan = existingLoan._id;
          scan.transactionId = existingLoan.transactionId || "";
          await scan.save().catch(() => {});
        }
        return returnExistingCredit(res, existingLoan, scan, false);
      }
    }

    const shop = await getShop();
    const { valid, errors, value } = validateAndNormalizeConfirm(req.body, {
      defaultLanguage: shop.smsLanguage || "rw",
      defaultCurrency: shop.currency || "RWF",
    });
    if (!valid) return res.status(400).json({ message: "Please fix the highlighted fields and try again.", errors, code: "VALIDATION_ERROR" });

    let customer = await Customer.findOne({ phone: value.customer.phone });
    let customerCreated = false;
    const customerName = value.customer.name;
    if (!customer) {
      const parts = customerName.split(/\s+/).filter(Boolean);
      const firstName = parts.shift() || customerName;
      const lastName = parts.join(" ");
      try {
        customer = await Customer.create({ firstName, lastName, phone: value.customer.phone, createdBy: req.user._id });
        customerCreated = true;
      } catch (error) {
        if (error.code === 11000) customer = await Customer.findOne({ phone: value.customer.phone });
        if (!customer) throw error;
      }
      if (customerCreated) {
        await Log.create({ type: "customer", customerName, amount: 0, loanId: "NEW", customer: customer._id });
        await logAudit({
          actor: req.user, action: "customer.created", entityType: "Customer", entityId: customer._id,
          details: { customerName, phone: value.customer.phone, via: "ai_confirm", scanId: scan?._id || null },
        });
      }
    }

    const displayName = `${customer.firstName || ""} ${customer.lastName || ""}`.trim() || customerName;
    const loanId = await generateLoanId();
    const transactionId = await generateTransactionId();
    const source = scan ? (scan.kind === "voice" ? "ai_voice" : "ai_image") : (req.body?.source === "ai_voice" ? "ai_voice" : req.body?.source === "ai_image" ? "ai_image" : "manual");
    const itemsStr = value.items.map((it) => `${it.qty}× ${it.name} — ${Number(it.price).toLocaleString()} RWF`).join(", ");
    const isOverdue = value.dueDate.getTime() < Date.now();
    const status = isOverdue ? "Overdue" : "Pending";
    const sourceLabel = source === "ai_voice" ? "AI voice note" : source === "ai_image" ? "AI image scan" : "Credit";

    const historyEntry = {
      type: "created",
      date: new Date(),
      lineItems: value.items,
      addedAmount: value.principal,
      previousPrincipal: 0,
      newPrincipal: value.principal,
      previousDueDate: null,
      newDueDate: value.dueDate,
      note: `${sourceLabel} confirmed (${transactionId}) with ${value.items.length} item${value.items.length === 1 ? "" : "s"}`,
      createdBy: req.user._id,
    };

    let loan;
    try {
      loan = await Loan.create({
        loanId,
        transactionId,
        customer: customer._id,
        items: itemsStr,
        lineItems: value.items,
        principal: value.principal,
        remaining: value.principal,
        status,
        dueDate: value.dueDate,
        transactionDate: value.transactionDate,
        source,
        originalImage: scan?._id || null,
        aiMeta: scan ? { model: scan.model || "", scanId: scan._id, extracted: scan.extracted, currency: value.currency, confirmedAt: new Date() } : null,
        ...(key ? { clientRequestId: key } : {}),
        createdBy: req.user._id,
        history: [historyEntry],
      });
    } catch (error) {
      if (error.code === 11000 && key) {
        const existingLoan = await Loan.findOne({ clientRequestId: key }).populate("customer");
        if (existingLoan) {
          if (scan && scan.status !== "confirmed") {
            scan.status = "confirmed";
            scan.loan = existingLoan._id;
            scan.transactionId = existingLoan.transactionId || "";
            await scan.save().catch(() => {});
          }
          return returnExistingCredit(res, existingLoan, scan, false);
        }
      }
      throw error;
    }

    if (scan) {
      scan.status = "confirmed";
      scan.loan = loan._id;
      scan.transactionId = transactionId;
      await scan.save().catch((error) => console.warn("Scan confirm mark failed:", error.message));
    }

    await Log.create({ type: "loan", customerName: displayName, amount: value.principal, loanId, loan: loan._id, customer: customer._id });
    await logAudit({
      actor: req.user, action: "credit.created", entityType: "Loan", entityId: loan._id,
      details: {
        loanId, transactionId, customerId: customer._id, customerName: displayName, customerCreated,
        principal: value.principal, currency: value.currency, source, scanId: scan?._id || null,
        itemCount: value.items.length, dueDate: value.dueDate.toISOString().slice(0, 10),
        transactionDate: value.transactionDate.toISOString().slice(0, 10), smsLanguage: value.language, sendSms: value.sendSms,
      },
    });

    try {
      await notifyShopOwner({
        type: "loan",
        customerName: displayName,
        amount: value.principal,
        loanId,
        loanDbId: loan._id,
        customerId: customer._id,
        ownerId: req.user._id,
        details: `${sourceLabel} (${transactionId}) — Items: ${itemsStr} Due: ${value.dueDate.toISOString().slice(0, 10)}${customerCreated ? " — New customer" : ""}`,
        skipCustomerSms: true,
      });
    } catch (error) {
      console.warn("AI credit admin notification failed:", error.message);
    }

    let smsRecord = null;
    if (value.sendSms) {
      try {
        const smsResult = await sendCreditSmsOnce({
          purpose: "credit",
          dedupeKey: creditDedupeKey(loan),
          customer,
          loan,
          language: value.language,
          actor: req.user,
          shop,
        });
        smsRecord = smsResult.record;
      } catch (error) {
        console.warn("Credit confirmation SMS failed:", error.message);
        await logAudit({ actor: req.user, action: "sms.error", entityType: "Loan", entityId: loan._id, details: { error: error.message } });
      }
    } else {
      await logAudit({ actor: req.user, action: "sms.skipped", entityType: "Loan", entityId: loan._id, details: { reason: "disabled by user", purpose: "credit" } });
    }

    const populated = await loan.populate("customer");
    res.status(201).json({
      loan: populated,
      customer: populated.customer,
      scan: scan ? { ...serializeScan(scan), status: "confirmed", loan: loan._id, transactionId } : null,
      customerCreated,
      sms: serializeCreditSms(smsRecord),
      duplicate: false,
      alreadyProcessed: false,
    });
  } catch (error) {
    console.error("Confirm credit failed:", error.name, error.message);
    if (error.code === 11000) return res.status(409).json({ message: "This credit was already saved. Refresh to view it.", code: "DUPLICATE" });
    if (error.name === "ValidationError") return res.status(400).json({ message: "Invalid credit details. Please review the form.", code: "VALIDATION_ERROR" });
    res.status(500).json({ message: "Could not save the credit. Please try again.", code: "CONFIRM_FAILED" });
  }
};

export const discardScan = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ message: "Scan not found." });
    const scan = await ScanImage.findById(id).select("status loan");
    if (!scan) return res.status(404).json({ message: "Scan not found." });
    if (scan.status === "confirmed") return res.status(409).json({ message: "Confirmed scans cannot be discarded.", code: "SCAN_ALREADY_CONFIRMED" });
    scan.status = "discarded";
    await scan.save();
    await auditFromReq(req, { action: "ai.scan_discarded", entityType: "ScanImage", entityId: id });
    res.json({ ok: true, status: "discarded" });
  } catch (error) {
    console.error("Discard scan failed:", error.message);
    res.status(500).json({ message: "Could not discard the scan." });
  }
};

export const getScanImage = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ message: "Image not found." });
    const scan = await ScanImage.findById(id).select("+imageData kind mimeType filename");
    if (!scan || scan.kind !== "image" || !scan.imageData) return res.status(404).json({ message: "Image not found." });
    res.setHeader("Content-Type", scan.mimeType || "image/jpeg");
    res.setHeader("Content-Length", String(scan.imageData.length));
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("Content-Disposition", `inline; filename="${String(scan.filename || "scan.jpg").replace(/["\r\n]/g, "")}"`);
    res.send(scan.imageData);
  } catch (error) {
    console.error("Get scan image failed:", error.message);
    res.status(500).json({ message: "Could not load the image." });
  }
};

export const resendCreditSmsHandler = async (req, res) => {
  try {
    const { id } = req.params;
    const query = mongoose.isValidObjectId(id) ? { $or: [{ _id: id }, { loanId: id }, { transactionId: id }] } : { $or: [{ loanId: id }, { transactionId: id }] };
    const loan = await Loan.findOne(query).populate("customer");
    if (!loan) return res.status(404).json({ message: "Credit not found." });
    const shop = await getShop();
    const result = await resendCreditSms({
      loan,
      customer: loan.customer,
      purpose: "credit",
      language: req.body?.language,
      actor: req.user,
      shop,
    });
    const sms = serializeCreditSms(result.record);
    if (result.record.status === "skipped") {
      return res.status(400).json({ success: false, message: "Customer has no valid phone number for SMS.", sms, duplicate: result.duplicate });
    }
    if (result.record.status === "failed") {
      return res.status(502).json({ success: false, message: "SMS could not be sent. Check the provider balance/settings and try again.", sms, duplicate: result.duplicate });
    }
    res.json({ success: true, sms, duplicate: result.duplicate });
  } catch (error) {
    console.error("Resend credit SMS failed:", error.message);
    res.status(500).json({ message: "Could not resend the SMS. Please try again." });
  }
};

export const getAiStatus = async (req, res) => {
  const configured = !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  const model = (process.env.GEMINI_MODEL || "gemini-2.5-flash").trim();
  res.json({ configured, model, beemConfigured: !!(process.env.BEEM_API_KEY && process.env.BEEM_SECRET_KEY) });
};
