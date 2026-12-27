import Loan from "../models/Loan.js";
import Log from "../models/Log.js";
import Payment from "../models/Payment.js";

const parseBoundary = (value, endOfDay = false) => {
  if (!value) return null;
  let date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) date = new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}`);
  else date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const resolveRange = ({ range, from, to } = {}, now = new Date()) => {
  let start = parseBoundary(from, false);
  let end = parseBoundary(to, true);
  if (range === "today" && !from && !to) {
    start = new Date(now); start.setHours(0, 0, 0, 0);
    end = new Date(now); end.setHours(23, 59, 59, 999);
  } else if (range === "week" && !from && !to) {
    start = new Date(now); start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 6);
    end = new Date(now); end.setHours(23, 59, 59, 999);
  } else if (range === "month" && !from && !to) {
    start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    end = new Date(now); end.setHours(23, 59, 59, 999);
  }
  return { start, end };
};

export const getStats = async (req, res) => {
  const { from, to, period = "6m", range } = req.query;
  const { start, end } = resolveRange({ range, from, to });
  const hasRange = !!(start || end);
  const periodFilter = hasRange ? { ...(start ? { $gte: start } : {}), ...(end ? { $lte: end } : {}) } : null;
  const loanPeriodQuery = hasRange ? { createdAt: periodFilter } : {};
  const paymentPeriodQuery = hasRange ? { createdAt: periodFilter } : {};

  const [allLoans, periodLoans, recentCredits, recentPayments, paymentTotals, overdueLoans, logs] = await Promise.all([
    Loan.find().lean(),
    Loan.find(loanPeriodQuery).select("principal remaining customer").lean(),
    Loan.find(loanPeriodQuery).sort({ createdAt: -1 }).limit(5).populate("customer", "firstName lastName phone").lean(),
    Payment.find(paymentPeriodQuery).sort({ createdAt: -1 }).limit(5).populate("customer", "firstName lastName phone").populate("loan", "loanId transactionId items").lean(),
    Payment.aggregate([
      { $match: paymentPeriodQuery },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    Loan.find({ status: "Overdue", remaining: { $gt: 0 } }).sort({ dueDate: 1 }).limit(10).populate("customer").lean(),
    Log.find(hasRange ? { createdAt: periodFilter } : {}).sort({ createdAt: -1 }).limit(10).lean(),
  ]);

  const totalOutstanding = allLoans.reduce((a, l) => a + (Number(l.remaining) || 0), 0);
  const activeDebtors = new Set(allLoans.filter((l) => l.remaining > 0).map((l) => String(l.customer))).size;
  const overdueBalance = allLoans.filter((l) => l.status === "Overdue").reduce((a, l) => a + (Number(l.remaining) || 0), 0);
  const collected = allLoans.reduce((a, l) => a + ((Number(l.principal) || 0) - (Number(l.remaining) || 0)), 0);
  const creditIssued = periodLoans.reduce((a, l) => a + (Number(l.principal) || 0), 0);
  const paymentsReceived = paymentTotals[0]?.total || 0;
  const paymentsCount = paymentTotals[0]?.count || 0;

  // Monthly credit-issued trend over all loans (independent of the dashboard period filter).
  const months = period === "12m" ? 12 : 6;
  const trend = [];
  const now = new Date();
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const next = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
    const sum = allLoans
      .filter((l) => l.createdAt && new Date(l.createdAt) >= d && new Date(l.createdAt) < next)
      .reduce((a, l) => a + (Number(l.principal) || 0), 0);
    trend.push({ label: d.toLocaleString("en-US", { month: "short" }), sum });
  }

  res.json({
    totalOutstanding,
    activeDebtors,
    customersWithDebt: activeDebtors,
    overdueBalance,
    collected,
    creditIssued,
    paymentsReceived,
    paymentsCount,
    creditCount: periodLoans.length,
    overdueLoans,
    recentCredits,
    recentPayments,
    logs,
    trend,
    period,
    from,
    to,
    range: { from: start, to: end },
  });
};

export const getLogs = async (req, res) => {
  const logs = await Log.find().sort({ createdAt: -1 }).limit(20);
  res.json(logs);
};
