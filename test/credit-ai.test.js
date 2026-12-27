import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePhone,
  normalizeExtractedCredit,
  validateAndNormalizeConfirm,
  validateImagePayload,
  MAX_IMAGE_BYTES,
} from "../src/utils/creditValidation.js";
import { buildCreditSmsMessage } from "../src/utils/creditSms.js";
import { resolveRange } from "../src/controllers/statsController.js";

test("normalizePhone handles Rwandan formats", () => {
  assert.equal(normalizePhone("0788123456"), "0788123456");
  assert.equal(normalizePhone("+250 788 123 456"), "0788123456");
  assert.equal(normalizePhone("250788123456"), "0788123456");
  assert.equal(normalizePhone("788123456"), "0788123456");
  assert.equal(normalizePhone("12345"), null);
  assert.equal(normalizePhone(""), null);
});

test("normalizeExtractedCredit keeps missing values null and recomputes totals", () => {
  const result = normalizeExtractedCredit({
    customer_name: "  Aline   Mukamana ",
    phone_number: "+250788123456",
    items: [{ product_name: "Rice 5kg", quantity: 2, unit_price: 3000, total: 9999 }],
    grand_total: 12000,
    currency: "rwf",
    transaction_date: "2026-12-20",
  }, "RWF");
  assert.equal(result.customer_name, "Aline Mukamana");
  assert.equal(result.phone_number, "0788123456");
  assert.equal(result.items[0].total, 6000);
  assert.equal(result.grand_total, 6000);
  assert.equal(result.currency, "RWF");
  assert.equal(result.transaction_date, "2026-12-20");
  assert.ok(result.warnings.length >= 2);
});

test("normalizeExtractedCredit leaves missing/unclear fields empty", () => {
  const result = normalizeExtractedCredit({ customer_name: null, items: [] }, "RWF");
  assert.equal(result.customer_name, null);
  assert.equal(result.phone_number, null);
  assert.equal(result.grand_total, null);
  assert.equal(result.transaction_date, null);
  assert.equal(result.currency, "RWF");
  assert.deepEqual(result.items, []);
});

test("normalizeExtractedCredit derives unit price from line total without inventing others", () => {
  const result = normalizeExtractedCredit({ items: [{ product_name: "Sugar", quantity: 3, total: 4500 }] }, "RWF");
  assert.equal(result.items[0].unit_price, 1500);
  assert.equal(result.items[0].total, 4500);
  assert.equal(result.grand_total, 4500);
});

test("validateAndNormalizeConfirm accepts a complete valid credit and recalculates principal", () => {
  const { valid, errors, value } = validateAndNormalizeConfirm({
    customer: { name: "Aline Mukamana", phone: "+250 788 123 456" },
    items: [
      { name: "Rice", qty: 2, price: 3500 },
      { name: "Oil", qty: 1, price: 4500 },
    ],
    dueDate: "2027-01-05",
    transactionDate: "2026-12-26",
    language: "en",
    idempotencyKey: "req-123",
    sendSms: false,
  }, { defaultLanguage: "rw", defaultCurrency: "RWF" });
  assert.equal(valid, true);
  assert.deepEqual(errors, {});
  assert.equal(value.customer.phone, "0788123456");
  assert.equal(value.principal, 11500);
  assert.equal(value.items[0].price, 3500);
  assert.equal(value.language, "en");
  assert.equal(value.sendSms, false);
  assert.equal(value.idempotencyKey, "req-123");
  assert.equal(value.dueDate.toISOString(), "2027-01-05T23:59:59.999Z");
  assert.equal(value.transactionDate.toISOString().slice(0, 10), "2026-12-26");
});

test("validateAndNormalizeConfirm rejects invalid customer, items, phone and dates", () => {
  const { valid, errors } = validateAndNormalizeConfirm({
    customer: { name: "", phone: "123" },
    items: [
      { name: "", qty: 0, price: -5 },
      { name: "Soap", qty: 1.5, price: "abc" },
    ],
    dueDate: "not-a-date",
    transactionDate: "also-bad",
  });
  assert.equal(valid, false);
  assert.ok(errors.customerName);
  assert.ok(errors.phone);
  assert.ok(errors["items.0.name"]);
  assert.ok(errors["items.0.qty"]);
  assert.ok(errors["items.0.price"]);
  assert.ok(errors["items.1.qty"]);
  assert.ok(errors["items.1.price"]);
  assert.ok(errors.dueDate);
  assert.ok(errors.transactionDate);
});

test("validateAndNormalizeConfirm rejects zero total and missing items", () => {
  const zero = validateAndNormalizeConfirm({
    customer: { name: "John Doe", phone: "0788123456" },
    items: [{ name: "Free item", qty: 1, price: 0 }],
    dueDate: "2027-01-01",
  }, { defaultLanguage: "rw" });
  assert.equal(zero.valid, false);
  assert.ok(zero.errors.items);
  assert.equal(zero.value.language, "rw");
  const none = validateAndNormalizeConfirm({ customer: { name: "John Doe", phone: "0788123456" }, items: [], dueDate: "2027-01-01" });
  assert.equal(none.valid, false);
  assert.ok(none.errors.items);
});

test("validateImagePayload validates data URLs, mime types and size", () => {
  const png = Buffer.from("fake image bytes").toString("base64");
  const ok = validateImagePayload({ image: `data:image/png;base64,${png}`, filename: "slip.png" });
  assert.equal(ok.error, undefined);
  assert.equal(ok.mimeType, "image/png");
  assert.equal(ok.size, Buffer.from("fake image bytes").length);
  assert.match(validateImagePayload({ image: `data:image/gif;base64,${png}` }).error, /Unsupported/);
  assert.match(validateImagePayload({ image: "" }).error, /Choose or take a photo/);
  assert.match(validateImagePayload({ image: "not base64!!" }).error, /not valid/);
  const huge = Buffer.alloc(MAX_IMAGE_BYTES + 1, 1).toString("base64");
  assert.match(validateImagePayload({ image: `data:image/jpeg;base64,${huge}` }).error, /too large/);
});

test("credit SMS templates include amount, outstanding balance and stay within 160 chars", () => {
  const creditEn = buildCreditSmsMessage({
    purpose: "credit", language: "en", customer: { firstName: "Aline" },
    amount: 11500, outstanding: 20000, dueDate: "2027-01-05", currency: "RWF",
  });
  assert.match(creditEn, /11,500 RWF/);
  assert.match(creditEn, /20,000 RWF/);
  assert.match(creditEn, /05\/01\/2027/);
  assert.ok(creditEn.length <= 160);
  const creditRw = buildCreditSmsMessage({
    purpose: "credit", language: "rw", customer: { firstName: "Aline" },
    amount: 11500, outstanding: 20000, dueDate: "2027-01-05", currency: "RWF",
  });
  assert.match(creditRw, /Muraho Aline/);
  assert.match(creditRw, /11,500 RWF/);
  assert.ok(creditRw.length <= 160);
  const payment = buildCreditSmsMessage({ purpose: "payment", language: "en", customer: { firstName: "Aline" }, amount: 5000, outstanding: 7000 });
  assert.match(payment, /5,000 RWF/);
  assert.match(payment, /7,000 RWF/);
  const reminder = buildCreditSmsMessage({ purpose: "reminder", language: "en", customer: { firstName: "Aline" }, outstanding: 7000, dueDate: "2026-12-20", overdue: true });
  assert.match(reminder, /overdue/);
  assert.ok(reminder.length <= 160);
});

test("resolveRange computes today, week, month and custom periods", () => {
  const now = new Date(2026, 11, 26, 14, 30, 0);
  const today = resolveRange({ range: "today" }, now);
  assert.equal(today.start.getHours(), 0);
  assert.equal(today.end.getHours(), 23);
  const week = resolveRange({ range: "week" }, now);
  assert.equal(week.start.getDate(), 20);
  assert.equal(week.start.getHours(), 0);
  assert.equal(week.end.getHours(), 23);
  const month = resolveRange({ range: "month" }, now);
  assert.equal(month.start.getDate(), 1);
  assert.equal(month.start.getMonth(), 11);
  const custom = resolveRange({ from: "2026-12-01T00:00:00.000Z", to: "2026-12-15T23:59:59.000Z" }, now);
  assert.equal(custom.start.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(custom.end.toISOString(), "2026-12-15T23:59:59.000Z");
});
