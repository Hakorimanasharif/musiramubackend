import express from "express";
import rateLimit from "express-rate-limit";
import { protect } from "../middleware/auth.js";
import {
  scanCreditImage,
  extractCreditVoice,
  confirmCredit,
  discardScan,
  getScanImage,
  resendCreditSmsHandler,
  getAiStatus,
} from "../controllers/aiController.js";

const router = express.Router();

router.use(protect);

// Cost / abuse guard for paid AI calls and outbound SMS resends.
const aiExtractLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 90,
  message: { message: "Too many AI scans. Please wait a little before trying again." },
  standardHeaders: true,
  legacyHeaders: false,
});
const aiConfirmLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 180,
  message: { message: "Too many attempts. Please wait a little before trying again." },
  standardHeaders: true,
  legacyHeaders: false,
});

router.get("/status", getAiStatus);
router.post("/scan", aiExtractLimiter, scanCreditImage);
router.post("/voice", aiExtractLimiter, extractCreditVoice);
router.post("/confirm", aiConfirmLimiter, confirmCredit);
router.post("/scans/:id/discard", discardScan);
router.get("/scans/:id/image", getScanImage);
router.post("/credits/:id/resend-sms", aiConfirmLimiter, resendCreditSmsHandler);

export default router;
