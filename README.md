# CreditLedger Backend

Shop Debt & Loan Management System API

## Stack
- Node.js + Express
- MongoDB + Mongoose
- JWT (email/phone login)
- bcryptjs, cors, morgan

## Netlify

See [NETLIFY.md](NETLIFY.md) for production setup and required environment variables.

## Setup
```bash
cd backend
npm install
cp .env.example .env  # edit MONGO_URI if needed
npm run seed   # creates admin + 6 customers + 9 loans
npm run dev    # http://localhost:5001
```

AI scanning needs `GEMINI_API_KEY` (optional `GEMINI_MODEL`, `GEMINI_API_URL`).
SMS uses Beem when `BEEM_API_KEY` + `BEEM_SECRET_KEY` are set, then SMSConnect, then eSMS, then simulated mode. See `.env.example` for all variables.

Demo login:
- Email: `admin@musiramu.rw` / `123456`
- Phone: `0788123456` / `123456`

## API Routes

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| POST | /api/auth/register | - | Register |
| POST | /api/auth/login | - | Login with email or phone |
| GET | /api/auth/me | Bearer | Get profile |
| PUT | /api/auth/me | Bearer | Update profile |
| GET | /api/customers?search=&page= | Bearer | List customers |
| POST | /api/customers | Bearer | Create customer |
| GET | /api/customers/:id | Bearer | Customer detail + loans |
| GET | /api/loans?status=&search=&page= | Bearer | List loans (All/Pending/Overdue/Paid) |
| POST | /api/loans | Bearer | Create loan with lineItems |
| POST | /api/loans/:id/pay | Bearer | Collect payment {amount} |
| GET | /api/stats?range=today\|week\|month&from=&to=&period= | Bearer | Dashboard stats, recent credits/payments, overdue, logs |
| GET | /api/shop | Bearer | Shop profile |
| PUT | /api/shop | Bearer | Update shop (including `smsLanguage`) |
| GET | /api/ai/status | Bearer | AI/SMS configuration status |
| POST | /api/ai/scan | Bearer | Extract credit from image `{image, mimeType, filename}` |
| POST | /api/ai/voice | Bearer | Extract credit from transcript `{transcript, language}` |
| POST | /api/ai/confirm | Bearer | Validate and save extracted credit (idempotent) |
| POST | /api/ai/scans/:id/discard | Bearer | Discard an unconfirmed scan |
| GET | /api/ai/scans/:id/image | Bearer | Original scan image (blob) |
| POST | /api/ai/credits/:id/resend-sms | Bearer | Resend credit confirmation SMS |
| POST | /api/sms/send | Bearer | Test send SMS {to, message} (Beem → SMSConnect → eSMS → simulated) |
| POST | /api/sms/otp | Bearer | Send OTP {to, purpose} |
| GET | /api/sms/balance | Bearer | Check eSMS wallet balance |
| GET | /api/sms/format?phone=0788... | Bearer | Debug phone formatter |
| GET | /api/email/status | Bearer | Email config status (real vs simulated) |
| POST | /api/email/send | Bearer | Test send email {to, subject, text, html} |
| POST | /api/email/test-notify | Bearer | Trigger Email+SMS together via shopNotifier |

## Frontend integration
Set `VITE_API_URL=http://localhost:5001` in `frontend/.env` and run `npm run dev` in `frontend` (default `http://localhost:5177`).

## Models
- User, Customer, Loan, Payment, ShopProfile, Log, ScanImage, CreditSms, AuditLog, SmsLog, Counter
# musiramubackend
