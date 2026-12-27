export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif"];
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_ITEMS = 100;

export const cleanString = (value, maxLength = 500) => {
  if (value == null) return "";
  const text = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ").replace(/\s+/g, " ").trim();
  return text.slice(0, maxLength);
};

export const roundMoney = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const toNumber = (value) => {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const str = String(value).trim();
  if (!str) return null;
  const negative = /^\(.*\)$/.test(str) || /^-/.test(str);
  const cleaned = str.replace(/[^\d.,]/g, "").replace(/,/g, "");
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  return negative ? -parsed : parsed;
};

// Normalize a Rwandan mobile number to local 10-digit format: 07XXXXXXXX.
export const normalizePhone = (value) => {
  if (value == null) return null;
  let digits = String(value).replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("00250")) digits = digits.slice(2);
  if (digits.startsWith("250") && digits.length === 12) digits = "0" + digits.slice(3);
  if (digits.length === 9 && digits.startsWith("7")) digits = "0" + digits;
  if (/^0\d{9}$/.test(digits)) return digits;
  return null;
};

export const normalizeDateOnly = (value) => {
  if (value == null || value === "") return null;
  if (typeof value === "string") {
    const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) {
      const y = Number(iso[1]), m = Number(iso[2]), d = Number(iso[3]);
      const dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      return null;
    }
    const dmy = value.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
    if (dmy) {
      const d = Number(dmy[1]), m = Number(dmy[2]), y = Number(dmy[3]);
      const dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
  }
  return null;
};

const dateFromInput = (value, endOfDay = false) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const normalized = normalizeDateOnly(value);
  if (!normalized) return null;
  const dt = new Date(`${normalized}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

// Reconciles AI output into a safe preview shape. Missing values stay null.
export const normalizeExtractedCredit = (raw, fallbackCurrency = "RWF") => {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const warnings = [];
  const items = [];
  const rawItems = Array.isArray(src.items) ? src.items.slice(0, MAX_ITEMS) : [];

  rawItems.forEach((it, index) => {
    const row = it && typeof it === "object" ? it : {};
    const productName = cleanString(row.product_name ?? row.name ?? row.item ?? row.product, 120);
    let quantity = toNumber(row.quantity ?? row.qty);
    if (quantity != null && quantity <= 0) quantity = null;
    if (quantity != null && !Number.isInteger(quantity)) warnings.push(`Item ${index + 1}: quantity is not a whole number — please verify.`);
    let unitPrice = toNumber(row.unit_price ?? row.price ?? row.unit_cost);
    if (unitPrice != null && unitPrice < 0) unitPrice = null;
    let total = toNumber(row.total ?? row.line_total);
    if (total != null && total < 0) total = null;

    if (unitPrice == null && total != null && quantity > 0) {
      unitPrice = roundMoney(total / quantity);
    }
    if (quantity != null && unitPrice != null) {
      const computed = roundMoney(quantity * unitPrice);
      if (total != null && Math.abs(total - computed) > 0.01) {
        warnings.push(`Item ${index + 1}: line total was recalculated as ${computed}.`);
      }
      total = computed;
    } else if (total == null && quantity != null && unitPrice != null) {
      total = roundMoney(quantity * unitPrice);
    }

    if (productName || quantity != null || unitPrice != null || total != null) {
      items.push({
        product_name: productName,
        quantity: quantity == null ? null : quantity,
        unit: cleanString(row.unit, 24),
        unit_price: unitPrice == null ? null : roundMoney(unitPrice),
        total: total == null ? null : roundMoney(total),
      });
    }
  });

  const rawGrand = toNumber(src.grand_total ?? src.total ?? src.total_amount);
  const allPriced = items.length > 0 && items.every((it) => it.total != null);
  let grandTotal = null;
  if (allPriced) {
    const computedGrand = roundMoney(items.reduce((sum, it) => sum + it.total, 0));
    if (rawGrand != null && Math.abs(rawGrand - computedGrand) > 0.01) {
      warnings.push(`Grand total was recalculated from the items as ${computedGrand}.`);
    }
    grandTotal = computedGrand;
  } else if (rawGrand != null) {
    grandTotal = roundMoney(rawGrand);
    if (items.length) warnings.push("Some item prices are missing — total may be incomplete.");
  }

  const currencyRaw = cleanString(src.currency, 12).toUpperCase();
  const currency = /^[A-Z]{2,6}$/.test(currencyRaw) ? currencyRaw : fallbackCurrency;

  const rawPhone = src.phone_number ?? src.phone ?? src.customer_phone;
  let phone = normalizePhone(rawPhone);
  if (!phone && rawPhone != null && String(rawPhone).trim()) {
    warnings.push("The phone number could not be read as a valid 10-digit number — please verify.");
  }

  return {
    customer_name: cleanString(src.customer_name ?? src.customer ?? src.name, 120) || null,
    phone_number: phone,
    items,
    grand_total: grandTotal,
    currency,
    transaction_date: normalizeDateOnly(src.transaction_date ?? src.date),
    warnings,
  };
};

export const validateImagePayload = (body = {}) => {
  const raw = body?.image;
  if (typeof raw !== "string" || !raw.trim()) return { error: "Choose or take a photo first." };
  let mimeType = cleanString(body.mimeType, 60).toLowerCase();
  let base64;
  const match = raw.match(/^data:([^;,]+)?(;base64)?,([\s\S]+)$/);
  if (match) {
    if (match[1]) mimeType = match[1].toLowerCase();
    base64 = match[3];
  } else {
    base64 = raw;
  }
  base64 = base64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return { error: "The image data is not valid." };
  mimeType = mimeType === "image/jpg" ? "image/jpeg" : mimeType;
  if (!ALLOWED_IMAGE_TYPES.includes(mimeType)) return { error: "Unsupported image type. Use JPEG, PNG, WEBP or HEIC." };
  if (mimeType === "image/jpg") mimeType = "image/jpeg";
  let buffer;
  try { buffer = Buffer.from(base64, "base64"); } catch { return { error: "The image data is not valid." }; }
  if (!buffer.length) return { error: "The image is empty." };
  if (buffer.length > MAX_IMAGE_BYTES) return { error: "Image is too large. Please use a photo under 8 MB." };
  return {
    buffer,
    mimeType,
    size: buffer.length,
    filename: cleanString(body.filename, 160) || (mimeType === "image/png" ? "scan.png" : "scan.jpg"),
  };
};

export const validateAndNormalizeConfirm = (body = {}, opts = {}) => {
  const errors = {};
  const customerInput = body.customer && typeof body.customer === "object" ? body.customer : {};
  const customerName = cleanString(customerInput.name ?? body.customerName, 120);
  if (!customerName) errors.customerName = "Customer name is required.";
  if (customerName.length === 1) errors.customerName = "Enter the customer's full name.";

  const phoneRaw = customerInput.phone ?? body.phone ?? "";
  let phone = null;
  if (!cleanString(phoneRaw)) errors.phone = "Phone number is required for SMS confirmations.";
  else {
    phone = normalizePhone(phoneRaw);
    if (!phone) errors.phone = "Enter a valid 10-digit phone number, e.g. 0788123456.";
  }

  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (!rawItems.length) errors.items = "Add at least one product or service.";
  else if (rawItems.length > MAX_ITEMS) errors.items = `Too many items (maximum ${MAX_ITEMS}).`;

  const items = [];
  rawItems.slice(0, MAX_ITEMS).forEach((rawItem, index) => {
    const item = rawItem && typeof rawItem === "object" ? rawItem : {};
    const name = cleanString(item.name ?? item.product_name, 120);
    const qty = Number(item.qty ?? item.quantity);
    const price = Number(item.price ?? item.unit_price);
    const prefix = `items.${index}`;
    if (!name) errors[`${prefix}.name`] = "Product or service name is required.";
    if (!Number.isFinite(qty) || !Number.isInteger(qty) || qty < 1 || qty > 1000000) {
      errors[`${prefix}.qty`] = "Quantity must be a whole number of at least 1.";
    }
    if (!Number.isFinite(price) || price < 0 || price > 1000000000000) {
      errors[`${prefix}.price`] = "Enter a valid unit price (0 or more).";
    }
    if (!errors[`${prefix}.name`] && !errors[`${prefix}.qty`] && !errors[`${prefix}.price`]) {
      items.push({ name, qty, price: roundMoney(price) });
    }
  });

  const principal = roundMoney(items.reduce((sum, item) => sum + item.qty * item.price, 0));
  if (!errors.items && rawItems.length && items.length === rawItems.length && principal <= 0) {
    errors.items = "The total credit amount must be greater than zero.";
  }

  let dueDate = null;
  if (!body.dueDate) errors.dueDate = "Due date is required.";
  else {
    dueDate = dateFromInput(body.dueDate, true);
    if (!dueDate) errors.dueDate = "Enter a valid due date.";
  }

  let transactionDate = new Date();
  if (body.transactionDate) {
    const parsed = dateFromInput(body.transactionDate);
    if (!parsed) errors.transactionDate = "Enter a valid transaction date.";
    else transactionDate = parsed;
  }

  const requestedLanguage = body.language;
  const defaultLanguage = opts.defaultLanguage === "rw" ? "rw" : "en";
  const language = requestedLanguage === "rw" || requestedLanguage === "en" ? requestedLanguage : defaultLanguage;

  const currencyRaw = cleanString(body.currency, 12).toUpperCase();
  const currency = /^[A-Z]{2,6}$/.test(currencyRaw) ? currencyRaw : (cleanString(opts.defaultCurrency, 12).toUpperCase() || "RWF");
  const idempotencyKey = cleanString(body.idempotencyKey, 128);

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    value: {
      customer: { name: customerName, phone },
      items,
      principal,
      dueDate,
      transactionDate,
      language,
      currency,
      sendSms: body.sendSms !== false,
      idempotencyKey,
      scanId: cleanString(body.scanId, 80),
    },
  };
};
