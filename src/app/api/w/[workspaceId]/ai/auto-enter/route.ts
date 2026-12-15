import { ApiError, apiWorkspace, json, parseBody, route } from "@/lib/api";
import { rateLimit } from "@/lib/auth/rate-limit";
import { extractTransaction } from "@/lib/ai/provider";
import { buildParseContext } from "@/lib/transactions/ai-context";
import { createTransaction, type TransactionInput } from "@/lib/accounting/transactions";
import { loanEmiLines, loanEmiProblems } from "@/lib/accounting/loan-emi";
import { formatMoney } from "@/lib/money";
import { z } from "zod";

const autoEnterSchema = z.object({
  text: z.string().trim().min(2, "Enter at least a few words").max(1000),
  source: z.enum(["VOICE", "TEXT"]).default("TEXT"),
});

export const POST = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "TRANSACTION_CREATE");
  const limit = await rateLimit(`auto-enter:${ctx.user.id}`, 60, 60);
  if (!limit.allowed) {
    throw new ApiError(429, `Too many requests. Please wait ${limit.retryAfter}s.`, "RATE_LIMITED");
  }

  const body = await parseBody(req, autoEnterSchema);
  const parseCtx = await buildParseContext(ctx);
  const parsed = await extractTransaction(body.text, parseCtx);

  // A loan EMI is one journal: principal to the loan, interest to expense, total from the bank.
  if (parsed.loan) {
    const loan = parsed.loan;
    const parts = {
      loanAccountId: loan.loanAccountId ?? "",
      principal: loan.principal ?? "",
      interest: loan.interest ?? "",
      interestAccountId: loan.interestAccountId,
      fromAccountId: loan.paymentAccountId ?? "",
    };
    const problems = loanEmiProblems(parts);
    const firstProblem = Object.values(problems)[0];
    if (firstProblem || !parsed.amount) {
      return json({ ok: true, posted: false, parsed, clarification: parsed.clarifications[0] ?? firstProblem ?? "Please review the loan EMI details." });
    }
    try {
      const created = await createTransaction(
        ctx,
        { type: "JOURNAL", date: parsed.date, description: parsed.description, paymentMethod: parsed.paymentMethod ?? undefined, lines: loanEmiLines(parts) },
        {
          source: body.source,
          intent: ctx.permissions.has("TRANSACTION_POST") ? "post" : "draft",
          rawInput: body.text,
          aiConfidence: parsed.confidence,
          extra: { voucherType: "PAYMENT" },
        },
      );
      const message = `Recorded: ${formatMoney(parsed.amount, ctx.workspace.defaultCurrency)} EMI for ${loan.loanAccountName} (principal ${formatMoney(parts.principal, ctx.workspace.defaultCurrency)}, interest ${formatMoney(parts.interest, ctx.workspace.defaultCurrency)}) via ${loan.paymentAccountName} (PAYMENT #${created.number})`;
      return json({ ok: true, posted: created.status === "POSTED", transaction: created, voucherType: "PAYMENT", message, parsed });
    } catch (err: unknown) {
      return json({ ok: true, posted: false, parsed, error: err instanceof Error ? err.message : "Requires review" });
    }
  }

  if (parsed.categoryId && parsed.fieldConfidence.category < 0.5) {
    return json({ ok: true, posted: false, parsed, clarification: `Please confirm the suggested category: ${parsed.categoryName}.` });
  }

  // If extraction succeeded with high/normal confidence and has type + amount
  if (parsed.type && parsed.amount && (parsed.paymentAccountId || parsed.categoryId || parsed.toAccountId)) {
    const voucherType =
      parsed.type === "EXPENSE"
        ? "PAYMENT"
        : parsed.type === "INCOME"
          ? "RECEIPT"
          : parsed.type === "TRANSFER"
            ? "CONTRA"
            : "JOURNAL";

    const input: TransactionInput = {
      type: parsed.type,
      date: parsed.date,
      amount: parsed.amount,
      currency: parsed.currency || ctx.workspace.defaultCurrency,
      description: parsed.description || (parsed.type === "EXPENSE" ? "Quick Expense" : "Quick Income"),
      categoryId: parsed.categoryId ?? undefined,
      // With no category, a directly named ledger account (e.g. one just added) takes its place.
      creditAccountId:
        parsed.type === "EXPENSE" || parsed.type === "TRANSFER"
          ? (parsed.paymentAccountId ?? undefined)
          : parsed.type === "INCOME" && !parsed.categoryId
            ? (parsed.ledgerAccountId ?? undefined)
            : undefined,
      debitAccountId:
        parsed.type === "INCOME"
          ? (parsed.paymentAccountId ?? undefined)
          : parsed.type === "TRANSFER"
            ? (parsed.toAccountId ?? undefined)
            : parsed.type === "EXPENSE" && !parsed.categoryId
              ? (parsed.ledgerAccountId ?? undefined)
              : undefined,
      paymentMethod: parsed.paymentMethod ?? undefined,
      customerName: parsed.counterpartyRole === "customer" ? parsed.counterparty : undefined,
      vendorName: parsed.counterpartyRole === "vendor" ? parsed.counterparty : undefined,
    };

    try {
      const created = await createTransaction(ctx, input, {
        source: body.source,
        intent: ctx.permissions.has("TRANSACTION_POST") ? "post" : "draft",
        rawInput: body.text,
        aiConfidence: parsed.confidence,
        extra: {
          voucherType,
        },
      });

      const amountFormatted = formatMoney(parsed.amount, ctx.workspace.defaultCurrency);
      const message = `Recorded: ${amountFormatted} for ${parsed.description} via ${parsed.paymentAccountName ?? "Account"} (${voucherType} #${created.number})`;

      return json({
        ok: true,
        posted: created.status === "POSTED",
        transaction: created,
        voucherType,
        message,
        parsed,
      });
    } catch (err: unknown) {
      // If posting failed due to approval required or missing field, return parsed so user can review
      return json({
        ok: true,
        posted: false,
        parsed,
        error: err instanceof Error ? err.message : "Requires review",
      });
    }
  }

  // Not enough information to auto-post, send parsed state with questions
  return json({
    ok: true,
    posted: false,
    parsed,
    clarification: parsed.clarifications[0] ?? "Could not fully understand the entry. Please review details.",
  });
});
