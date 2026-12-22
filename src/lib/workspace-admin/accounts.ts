import { z } from "zod";
import { states, validGstin } from "@/lib/accounting/gst-india";
import { ITC_USES } from "@/lib/accounting/gst-setoff";
import type { AccountType } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit, diff } from "@/lib/audit";
import { badRequest, conflict, notFound } from "@/lib/errors";
import { accountBalances } from "@/lib/accounting/reports";
import { isoDate } from "@/lib/dates";
import { money2 } from "@/lib/money";
import { canHoldForeignCurrency, foreignBalances } from "@/lib/accounting/foreign-accounts";
import {
  ACCOUNT_CODE_RE,
  ACCOUNT_TYPES,
  BANK_DETAIL_SUBTYPES,
  SUBTYPES_BY_TYPE,
  SYSTEM_ONLY_SUBTYPES,
  subtypeLabel,
} from "./constants";
import { TX_OPTIONS, auditMeta, optionalText, type AdminCtx } from "./common";

export type AccountRow = {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  description: string | null;
  bankName: string | null;
  accountNumberLast4: string | null;
  partyType: string | null;
  gstin: string | null;
  pan: string | null;
  state: string | null;
  address: string | null;
  email: string | null;
  phone: string | null;
  interestRate: string | null;
  creditLimit: string | null;
  creditDays: number | null;
  /** Suppliers registered as micro, small or medium enterprises (Udyam). */
  msmeType: string | null;
  udyamNumber: string | null;
  msmeActivity: string | null;
  msmeAgreedDays: number | null;
  /** Expense ledgers: what GST on bills booked here can be claimed as, by default. */
  itcUse: string | null;
  isActive: boolean;
  isSystem: boolean;
  openingBalance: string;
  openingBalanceDate: string | null;
  balance: string;
  /** Kept in a foreign currency: its code and the balance in it. */
  currency: string | null;
  foreignBalance: string | null;
  hasLedgerEntries: boolean;
  usedByTransactions: boolean;
  categoryCount: number;
  activeCategoryCount: number;
};

export async function listAccounts(workspaceId: string): Promise<AccountRow[]> {
  const [accounts, balances] = await Promise.all([
    prisma.account.findMany({
      where: { workspaceId },
      select: {
        id: true,
        code: true,
        name: true,
        type: true,
        subtype: true,
        description: true,
        bankName: true,
        accountNumberLast4: true,
        partyType: true,
        gstin: true,
        pan: true,
        state: true,
        address: true,
        email: true,
        phone: true,
        interestRate: true,
        creditLimit: true,
        creditDays: true,
        msmeType: true,
        udyamNumber: true,
        msmeActivity: true,
        msmeAgreedDays: true,
        itcUse: true,
        isActive: true,
        isSystem: true,
        openingBalance: true,
        openingBalanceDate: true,
        currency: true,
        _count: { select: { journalLines: true, debitTxns: true, creditTxns: true, categories: true } },
        categories: { where: { isActive: true }, select: { id: true } },
      },
      orderBy: [{ type: "asc" }, { code: "asc" }],
    }),
    accountBalances(workspaceId),
  ]);
  const balanceById = new Map(balances.map((b) => [b.id, b.balance]));
  const foreign = accounts.some((a) => a.currency) ? await foreignBalances(workspaceId) : new Map();
  return accounts.map((a) => ({
    id: a.id,
    code: a.code,
    name: a.name,
    type: a.type,
    subtype: a.subtype,
    description: a.description,
    bankName: a.bankName,
    accountNumberLast4: a.accountNumberLast4,
    partyType: a.partyType,
    gstin: a.gstin,
    pan: a.pan,
    state: a.state,
    address: a.address,
    email: a.email,
    phone: a.phone,
    interestRate: a.interestRate !== null ? a.interestRate.toString() : null,
    creditLimit: a.creditLimit !== null ? a.creditLimit.toString() : null,
    creditDays: a.creditDays,
    msmeType: a.msmeType,
    udyamNumber: a.udyamNumber,
    msmeActivity: a.msmeActivity,
    msmeAgreedDays: a.msmeAgreedDays,
    itcUse: a.itcUse,
    isActive: a.isActive,
    isSystem: a.isSystem,
    openingBalance: money2(a.openingBalance),
    openingBalanceDate: a.openingBalanceDate ? isoDate(a.openingBalanceDate) : null,
    balance: balanceById.get(a.id) ?? "0.00",
    currency: a.currency,
    foreignBalance: a.currency ? money2(foreign.get(a.id)?.foreign ?? 0) : null,
    hasLedgerEntries: a._count.journalLines > 0,
    usedByTransactions: a._count.debitTxns + a._count.creditTxns > 0,
    categoryCount: a._count.categories,
    activeCategoryCount: a.categories.length,
  }));
}

const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(1, "Enter an account code")
  .max(30, "Codes are at most 30 characters")
  .regex(ACCOUNT_CODE_RE, "Use uppercase letters, digits and single dashes (e.g. BANK-HDFC)");

const last4Schema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || /^\d{4}$/.test(v), "Enter exactly the last 4 digits");

const gstinSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v.toUpperCase() : null))
  .refine((v) => v === null || validGstin(v), "Enter a valid 15-character GSTIN");
const panSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v.toUpperCase() : null))
  .refine((v) => v === null || /^[A-Z]{5}\d{4}[A-Z]$/.test(v), "Enter a valid 10-character PAN");
const stateSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || Object.hasOwn(states, v), "Choose a state");

const emailSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v.toLowerCase() : null))
  .refine((v) => v === null || (v.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)), "Enter a valid email address");
const phoneSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v.replace(/[\s()-]/g, "") : null))
  .refine((v) => v === null || /^\+?\d{6,15}$/.test(v), "Enter a valid phone number");
const interestRateSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || /^\d{1,2}(\.\d{1,2})?$/.test(v), "Enter a yearly rate such as 18, or 0 for none");
const creditLimitSchema = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v.replace(/,/g, "") : null))
  .refine((v) => v === null || /^\d{1,15}(\.\d{1,2})?$/.test(v), "Enter the most they may owe, such as 50000");
const creditDaysSchema = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => (v === null || v === undefined || v === "" ? null : Number(v)))
  .refine((v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 365), "Enter a number of days from 0 to 365");
const msmeTypeSchema = z.enum(["MICRO", "SMALL", "MEDIUM"]).nullish().or(z.literal("")).transform((v) => v || null);
const msmeActivitySchema = z.enum(["MANUFACTURING", "SERVICES", "TRADING"]).nullish().or(z.literal("")).transform((v) => v || null);
/** Udyam registration number, e.g. UDYAM-TN-02-0012345. */
const udyamSchema = z
  .string()
  .trim()
  .toUpperCase()
  .nullish()
  .transform((v) => (v ? v.replace(/\s/g, "") : null))
  .refine((v) => v === null || /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(v), "Enter the Udyam number like UDYAM-TN-02-0012345");
/** Days agreed in writing to pay an MSME supplier; the law allows at most 45. Empty: no written agreement (15 days). */
const msmeDaysSchema = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => (v === null || v === undefined || v === "" ? null : Number(v)))
  .refine((v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 45), "An agreement can give at most 45 days");
const itcUseSchema = z.enum(ITC_USES).nullish().or(z.literal("")).transform((v) => (v && v !== "ELIGIBLE" ? v : null));

/** A bank, cash or wallet account kept in a foreign currency: its ISO code. Empty: the workspace's own currency. */
const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => v === "" || /^[A-Z]{3}$/.test(v), "Choose a currency")
  .nullish()
  .transform((v) => v || null);

const subtypeSchema = z
  .string()
  .trim()
  .max(40)
  .nullish()
  .transform((v) => (v ? v.toUpperCase() : null));

export const accountCreateSchema = z.object({
  code: codeSchema,
  name: z.string().trim().min(2, "Account name must be at least 2 characters").max(120),
  type: z.enum(ACCOUNT_TYPES),
  subtype: subtypeSchema,
  description: optionalText(500),
  bankName: optionalText(120),
  accountNumberLast4: last4Schema,
  gstin: gstinSchema,
  pan: panSchema,
  state: stateSchema,
  address: optionalText(400),
  email: emailSchema,
  phone: phoneSchema,
  interestRate: interestRateSchema,
  creditLimit: creditLimitSchema,
  creditDays: creditDaysSchema,
  msmeType: msmeTypeSchema,
  udyamNumber: udyamSchema,
  msmeActivity: msmeActivitySchema,
  msmeAgreedDays: msmeDaysSchema,
  itcUse: itcUseSchema,
  currency: currencySchema,
  isActive: z.boolean().default(true),
});

export const accountUpdateSchema = z.object({
  code: codeSchema.optional(),
  name: z.string().trim().min(2, "Account name must be at least 2 characters").max(120).optional(),
  type: z.enum(ACCOUNT_TYPES).optional(),
  subtype: subtypeSchema.optional(),
  description: optionalText(500).optional(),
  bankName: optionalText(120).optional(),
  accountNumberLast4: last4Schema.optional(),
  gstin: gstinSchema.optional(),
  pan: panSchema.optional(),
  state: stateSchema.optional(),
  address: optionalText(400).optional(),
  email: emailSchema.optional(),
  phone: phoneSchema.optional(),
  interestRate: interestRateSchema.optional(),
  creditLimit: creditLimitSchema.optional(),
  creditDays: creditDaysSchema.optional(),
  msmeType: msmeTypeSchema.optional(),
  udyamNumber: udyamSchema.optional(),
  msmeActivity: msmeActivitySchema.optional(),
  msmeAgreedDays: msmeDaysSchema.optional(),
  itcUse: itcUseSchema.optional(),
  currency: currencySchema.optional(),
  isActive: z.boolean().optional(),
});

/** MSME details belong together: a type needs the Udyam number, and without a type nothing else is kept. */
function msmeFields(v: { msmeType?: string | null; udyamNumber?: string | null; msmeActivity?: string | null; msmeAgreedDays?: number | null }) {
  if (!v.msmeType) return { msmeType: null, udyamNumber: null, msmeActivity: null, msmeAgreedDays: null };
  if (!v.udyamNumber) throw badRequest("Enter the supplier's Udyam registration number.");
  return { msmeType: v.msmeType, udyamNumber: v.udyamNumber, msmeActivity: v.msmeActivity ?? null, msmeAgreedDays: v.msmeAgreedDays ?? null };
}

function assertSubtypeFits(type: AccountType, subtype: string | null) {
  if (subtype && !SUBTYPES_BY_TYPE[type].includes(subtype)) {
    throw badRequest(`"${subtypeLabel(subtype)}" is not a valid subtype for ${type.toLowerCase()} accounts`);
  }
}

async function assertUnique(workspaceId: string, code: string | undefined, name: string | undefined, exceptId?: string) {
  const not = exceptId ? { id: { not: exceptId } } : {};
  if (code) {
    const clash = await prisma.account.findFirst({ where: { workspaceId, code, ...not }, select: { name: true } });
    if (clash) throw conflict(`Code ${code} is already used by "${clash.name}"`);
  }
  if (name) {
    const clash = await prisma.account.findFirst({ where: { workspaceId, name: { equals: name, mode: "insensitive" }, ...not }, select: { code: true } });
    if (clash) throw conflict(`An account named "${name}" already exists (${clash.code})`);
  }
}

export async function createAccount(ctx: AdminCtx, body: z.infer<typeof accountCreateSchema>) {
  assertSubtypeFits(body.type, body.subtype);
  if (body.subtype && SYSTEM_ONLY_SUBTYPES.includes(body.subtype)) {
    throw badRequest(`${subtypeLabel(body.subtype)} is reserved for the built-in system account`);
  }
  await assertUnique(ctx.workspace.id, body.code, body.name);
  const currency = body.currency && body.currency !== ctx.workspace.defaultCurrency ? body.currency : null;
  if (currency && !canHoldForeignCurrency(body)) throw badRequest("Only bank, cash and wallet accounts can be kept in a foreign currency.");
  const bankDetails = body.subtype && BANK_DETAIL_SUBTYPES.includes(body.subtype);
  const data = {
    code: body.code,
    name: body.name,
    type: body.type,
    subtype: body.subtype,
    description: body.description,
    bankName: bankDetails ? body.bankName : null,
    accountNumberLast4: bankDetails ? body.accountNumberLast4 : null,
    gstin: body.gstin ?? null,
    pan: body.pan ?? null,
    // A GSTIN starts with its state code.
    state: body.gstin ? body.gstin.slice(0, 2) : (body.state ?? null),
    address: body.address ?? null,
    email: body.email ?? null,
    phone: body.phone ?? null,
    interestRate: body.interestRate ?? null,
    creditLimit: body.creditLimit ?? null,
    creditDays: body.creditDays ?? null,
    ...msmeFields(body),
    itcUse: body.type === "EXPENSE" ? (body.itcUse ?? null) : null,
    currency,
    isActive: body.isActive,
  };
  return prisma.$transaction(async (tx) => {
    const account = await tx.account.create({ data: { workspaceId: ctx.workspace.id, ...data } });
    await audit(tx, { ...auditMeta(ctx), entityType: "ACCOUNT", entityId: account.id, action: "ACCOUNT_CREATED", after: data });
    return { id: account.id, code: account.code, name: account.name };
  }, TX_OPTIONS);
}

export async function updateAccount(ctx: AdminCtx, accountId: string, body: z.infer<typeof accountUpdateSchema>) {
  const wsId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    // Lock the row so concurrent edits cannot interleave with the usage checks below.
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} AND "workspaceId" = ${wsId} FOR UPDATE`;
    const account = await tx.account.findFirst({
      where: { id: accountId, workspaceId: wsId },
      include: {
        _count: { select: { journalLines: true, debitTxns: true, creditTxns: true, categories: true } },
        categories: { where: { isActive: true }, select: { name: true } },
      },
    });
    if (!account) throw notFound("Account not found");

    const type = body.type ?? account.type;
    const subtype = body.subtype !== undefined ? body.subtype : account.subtype;
    const isActive = body.isActive ?? account.isActive;

    if (type !== account.type) {
      if (account.isSystem) throw badRequest("System accounts cannot change type");
      if (account._count.journalLines > 0) throw badRequest("This account already has ledger entries, so its type cannot change. Create a new account instead.");
      if (account._count.debitTxns + account._count.creditTxns > 0) throw badRequest("Transactions already use this account, so its type cannot change");
      if (account._count.categories > 0) throw badRequest("Categories are linked to this account. Relink them before changing its type.");
    }
    if (subtype !== account.subtype) {
      if (account.isSystem) throw badRequest("System accounts cannot change subtype");
      if (subtype && SYSTEM_ONLY_SUBTYPES.includes(subtype)) throw badRequest(`${subtypeLabel(subtype)} is reserved for the built-in system account`);
    }
    assertSubtypeFits(type, subtype);
    if (!isActive && account.isActive) {
      if (account.isSystem) throw badRequest("System accounts cannot be deactivated");
      if (account.categories.length) {
        const names = account.categories.map((c) => c.name).join(", ");
        throw badRequest(`Active categories use this account (${names}). Deactivate them or link them to another account first.`);
      }
    }

    const code = body.code ?? account.code;
    const name = body.name ?? account.name;
    if (code !== account.code || name.toLowerCase() !== account.name.toLowerCase()) {
      const not = { id: { not: account.id } };
      if (code !== account.code) {
        const clash = await tx.account.findFirst({ where: { workspaceId: wsId, code, ...not }, select: { name: true } });
        if (clash) throw conflict(`Code ${code} is already used by "${clash.name}"`);
      }
      if (name.toLowerCase() !== account.name.toLowerCase()) {
        const clash = await tx.account.findFirst({ where: { workspaceId: wsId, name: { equals: name, mode: "insensitive" }, ...not }, select: { code: true } });
        if (clash) throw conflict(`An account named "${name}" already exists (${clash.code})`);
      }
    }

    const wanted = body.currency !== undefined ? body.currency : account.currency;
    const currency = wanted && wanted !== ctx.workspace.defaultCurrency ? wanted : null;
    if (currency !== account.currency) {
      if (account._count.journalLines > 0 || account._count.debitTxns + account._count.creditTxns > 0) {
        throw badRequest("This account already has entries, so its currency can't change. Create a new account for the other currency.");
      }
    }
    if (currency && !canHoldForeignCurrency({ type, subtype })) throw badRequest("Only bank, cash and wallet accounts can be kept in a foreign currency.");
    const bankDetails = Boolean(subtype && BANK_DETAIL_SUBTYPES.includes(subtype));
    const next = {
      code,
      name,
      type,
      subtype,
      description: body.description !== undefined ? body.description : account.description,
      bankName: bankDetails ? (body.bankName !== undefined ? body.bankName : account.bankName) : null,
      accountNumberLast4: bankDetails ? (body.accountNumberLast4 !== undefined ? body.accountNumberLast4 : account.accountNumberLast4) : null,
      gstin: body.gstin !== undefined ? body.gstin : account.gstin,
      pan: body.pan !== undefined ? body.pan : account.pan,
      state: body.gstin ? body.gstin.slice(0, 2) : body.state !== undefined ? body.state : account.state,
      address: body.address !== undefined ? body.address : account.address,
      email: body.email !== undefined ? body.email : account.email,
      phone: body.phone !== undefined ? body.phone : account.phone,
      interestRate: body.interestRate !== undefined ? body.interestRate : account.interestRate !== null ? account.interestRate.toString() : null,
      creditLimit: body.creditLimit !== undefined ? body.creditLimit : account.creditLimit !== null ? account.creditLimit.toString() : null,
      creditDays: body.creditDays !== undefined ? body.creditDays : account.creditDays,
      ...msmeFields({
        msmeType: body.msmeType !== undefined ? body.msmeType : account.msmeType,
        udyamNumber: body.udyamNumber !== undefined ? body.udyamNumber : account.udyamNumber,
        msmeActivity: body.msmeActivity !== undefined ? body.msmeActivity : account.msmeActivity,
        msmeAgreedDays: body.msmeAgreedDays !== undefined ? body.msmeAgreedDays : account.msmeAgreedDays,
      }),
      itcUse: type === "EXPENSE" ? (body.itcUse !== undefined ? body.itcUse : account.itcUse) : null,
      currency,
      isActive,
    };
    const current = {
      code: account.code,
      name: account.name,
      type: account.type,
      subtype: account.subtype,
      description: account.description,
      bankName: account.bankName,
      accountNumberLast4: account.accountNumberLast4,
      gstin: account.gstin,
      pan: account.pan,
      state: account.state,
      address: account.address,
      email: account.email,
      phone: account.phone,
      interestRate: account.interestRate !== null ? account.interestRate.toString() : null,
      creditLimit: account.creditLimit !== null ? account.creditLimit.toString() : null,
      creditDays: account.creditDays,
      msmeType: account.msmeType,
      udyamNumber: account.udyamNumber,
      msmeActivity: account.msmeActivity,
      msmeAgreedDays: account.msmeAgreedDays,
      itcUse: account.itcUse,
      currency: account.currency,
      isActive: account.isActive,
    };
    const d = diff(current, next);
    if (!d.changed) return { id: account.id, changed: false };

    await tx.account.update({ where: { id: account.id }, data: next });
    const action = next.isActive !== account.isActive ? (next.isActive ? "ACCOUNT_REACTIVATED" : "ACCOUNT_DEACTIVATED") : "ACCOUNT_UPDATED";
    await audit(tx, {
      ...auditMeta(ctx),
      entityType: "ACCOUNT",
      entityId: account.id,
      action,
      before: { account: `${account.code} · ${account.name}`, ...d.before },
      after: { account: `${next.code} · ${next.name}`, ...d.after },
    });
    return { id: account.id, changed: true };
  }, TX_OPTIONS);
}

export const openingBalanceSchema = z.object({
  amount: z
    .string()
    .trim()
    .transform((v) => v.replace(/,/g, ""))
    .refine((v) => /^-?\d+(\.\d{1,2})?$/.test(v), "Enter an amount with at most 2 decimals (negative allowed)")
    .refine((v) => v.replace("-", "").split(".")[0]!.length <= 15, "Amount is too large"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid date"),
  /** For an account kept in a foreign currency: the balance in that currency and the rate it is booked at. */
  foreign: z.string().trim().transform((v) => v.replace(/,/g, "")).refine((v) => /^-?\d{1,15}(\.\d{1,2})?$/.test(v), "Enter the foreign amount with at most 2 decimals").optional(),
  rate: z.string().trim().refine((v) => /^\d{1,9}(\.\d{1,6})?$/.test(v) && Number(v) > 0, "Enter the exchange rate, e.g. 83.25").optional(),
});
