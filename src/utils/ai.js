import axios from "axios";
import { normalizeExtractedCredit } from "./creditValidation.js";

const DEFAULT_MODEL = "gemini-2.5-flash";
const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export class AiError extends Error {
  constructor(message, status = 502, code = "AI_ERROR") {
    super(message);
    this.name = "AiError";
    this.status = status;
    this.code = code;
  }
}

const responseSchema = {
  type: "OBJECT",
  properties: {
    customer_name: { type: "STRING", nullable: true },
    phone_number: { type: "STRING", nullable: true },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          product_name: { type: "STRING", nullable: true },
          quantity: { type: "NUMBER", nullable: true },
          unit: { type: "STRING", nullable: true },
          unit_price: { type: "NUMBER", nullable: true },
          total: { type: "NUMBER", nullable: true },
        },
        required: ["product_name", "quantity", "unit", "unit_price", "total"],
      },
    },
    grand_total: { type: "NUMBER", nullable: true },
    currency: { type: "STRING", nullable: true },
    transaction_date: { type: "STRING", nullable: true },
  },
  required: ["customer_name", "phone_number", "items", "grand_total", "currency", "transaction_date"],
};

const FIELD_RULES = `Return ONLY the JSON object matching the provided schema.
Rules:
- Extract only what is clearly visible/audible. Never invent names, phone numbers, quantities, prices, totals, dates or currency. Use null for anything missing or unclear.
- customer_name: customer's full name as written/spoken.
- phone_number: customer phone if present. Prefer a Rwandan local 10-digit number starting with 07; convert +2507XXXXXXXX to 07XXXXXXXX.
- items: each product/service line with product_name, quantity, unit (optional, e.g. pcs, kg), unit_price (price per single unit) and total (line total = quantity × unit_price).
- grand_total: the printed/spoken total amount, not a guess.
- currency: currency code shown/spoken (e.g. RWF, USD); null if not shown.
- transaction_date: date of the sale/credit in YYYY-MM-DD; null if unclear.`;

const buildImagePrompt = () => `You are an AI assistant that reads photos of handwritten or printed shop credit slips, receipts, invoices and order lists for a Rwandan shop credit ledger.
Analyse the image and extract the credit transaction data. ${FIELD_RULES}`;

const buildVoicePrompt = (language) => `You are an AI assistant that reads transcripts of a shopkeeper describing a credit sale to a customer. The transcript may be in Kinyarwanda, English, or a mix of both.
Extract the credit transaction data. Spoken language hint: ${language || "unknown"}. ${FIELD_RULES}`;

export const getAiConfig = () => {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  const model = (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();
  const baseUrl = (process.env.GEMINI_API_URL || DEFAULT_BASE_URL).replace(/\/$/, "");
  return { apiKey, model, baseUrl };
};

const parseJsonResponse = (text) => {
  if (!text || !String(text).trim()) throw new AiError("AI returned an empty response. Please try again.", 502, "AI_EMPTY_RESPONSE");
  let cleaned = String(text).trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  try { return JSON.parse(cleaned); } catch {}
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch {}
  }
  throw new AiError("AI returned an unreadable response. Please try again.", 502, "AI_BAD_RESPONSE");
};

const callGemini = async ({ parts, responseMimeType, schema }) => {
  const { apiKey, model, baseUrl } = getAiConfig();
  if (!apiKey) {
    throw new AiError("AI scanning is not configured yet. Add GEMINI_API_KEY to the backend environment and restart the server.", 503, "AI_NOT_CONFIGURED");
  }
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0,
      responseMimeType,
      ...(schema ? { responseSchema: schema } : {}),
    },
  };
  const maxAttempts = 2;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await axios.post(url, body, {
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        timeout: 20000,
      });
      const data = response.data;
      const candidate = data?.candidates?.[0];
      const blocked = data?.promptFeedback?.blockReason || candidate?.finishReason;
      const text = candidate?.content?.parts?.map((p) => p.text || "").join("") || "";
      if (!text) {
        if (blocked && blocked !== "STOP") {
          throw new AiError("The image could not be processed by AI. Try a clearer photo.", 422, "AI_BLOCKED");
        }
        throw new AiError("AI returned an empty response. Please try again.", 502, "AI_EMPTY_RESPONSE");
      }
      return { text, model };
    } catch (error) {
      if (error instanceof AiError) throw error;
      const status = error.response?.status;
      const providerMessage = String(error.response?.data?.error?.message || error.message || "");
      lastError = error;
      if (status === 429 || status === 500 || status === 503 || status === 504) {
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 350 * attempt));
          continue;
        }
        if (status === 429) throw new AiError("AI service is busy right now. Please wait a moment and try again.", 429, "AI_RATE_LIMITED");
        throw new AiError("AI service is temporarily unavailable. Please try again shortly.", 503, "AI_UNAVAILABLE");
      }
      if (status === 400 || status === 401 || status === 403) {
        console.warn("Gemini request rejected:", status, providerMessage.slice(0, 300));
        if (status === 400 && /api key|api_key|expired/i.test(providerMessage)) {
          throw new AiError("AI service authentication failed. Check GEMINI_API_KEY on the backend.", 503, "AI_AUTH_FAILED");
        }
        if (/image|mime|inline|size/i.test(providerMessage)) {
          throw new AiError("The image could not be processed. Use a clear JPEG, PNG or WEBP photo under 8 MB.", 422, "AI_BAD_IMAGE");
        }
        throw new AiError("AI service rejected the request. Check the GEMINI_API_KEY and GEMINI_MODEL settings.", 502, "AI_REQUEST_REJECTED");
      }
      throw new AiError("Could not reach the AI service. Please try again.", 502, "AI_UNREACHABLE");
    }
  }
  throw new AiError("AI service is temporarily unavailable. Please try again shortly.", 503, "AI_UNAVAILABLE");
};

export const extractCreditFromImage = async ({ buffer, mimeType, currency = "RWF" }) => {
  const part = { inline_data: { mime_type: mimeType, data: buffer.toString("base64") } };
  const { text, model } = await callGemini({
    parts: [{ text: buildImagePrompt() }, part],
    responseMimeType: "application/json",
    schema: responseSchema,
  });
  const raw = parseJsonResponse(text);
  return { extracted: normalizeExtractedCredit(raw, currency), raw, model };
};

export const extractCreditFromVoice = async ({ transcript, language = "", currency = "RWF" }) => {
  const { text, model } = await callGemini({
    parts: [{ text: `${buildVoicePrompt(language)}\n\nTranscript:\n${transcript}` }],
    responseMimeType: "application/json",
    schema: responseSchema,
  });
  const raw = parseJsonResponse(text);
  const extracted = normalizeExtractedCredit(raw, currency);
  return { extracted, raw, model };
};
