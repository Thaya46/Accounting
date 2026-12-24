import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { bankRows, BUILT_IN, layoutSpec, type BankFileInput } from "@/lib/accounting/bank-file";
import { PASS_MINUTES, passFor, passOpens, readShareToken, shareToken } from "@/lib/share-links";
import { documentEmail, payslipEmail } from "@/lib/email/templates";

beforeAll(() => {
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
});

describe("the bank file for suppliers", () => {
  const input: BankFileInput = {
    debitAccount: "111122223333", debitIfsc: "HDFC0000001", date: "2026-12-24", remarks: "PR/26-27/0001",
    payments: [
      { code: "S-1", name: "Alpha Traders", account: "50100000000017", ifsc: "ICIC0000017", bank: null, amount: "9000.00", email: "accounts@alpha.test", remarks: "A-1, A-2" },
      { code: "S-2", name: "Beta Mills", account: "00112233445566", ifsc: "HDFC0000099", bank: "HDFC Bank", amount: "10000.00" },
    ],
  };
  const general = BUILT_IN.find((b) => b.key === "general")!.spec;
  it("puts each supplier's bills in the remarks, or the payment's own", () => {
    const spec = layoutSpec.parse({ ...general, columns: [{ field: "NAME", heading: "Name", text: "" }, { field: "EMAIL", heading: "Email", text: "" }, { field: "NARRATION", heading: "Remarks", text: "" }, { field: "MODE", heading: "Mode", text: "" }] });
    expect(bankRows(spec, input).map((r) => r.map(String))).toEqual([["Name", "Email", "Remarks", "Mode"], ["Alpha Traders", "accounts@alpha.test", "A 1 A 2", "NEFT"], ["Beta Mills", "", "PR 26 27 0001", "IFT"]]);
  });
});

describe("links to orders and payslips", () => {
  const now = Date.UTC(2026, 11, 24);
  it("say what kind of document they open", () => {
    expect(readShareToken(shareToken("o", "ws1", "doc1", now), now)).toMatchObject({ kind: "o", transactionId: "doc1" });
    expect(readShareToken(shareToken("p", "ws1", "line1", now), now)).toMatchObject({ kind: "p", transactionId: "line1" });
    expect(readShareToken(shareToken("x" as "p", "ws1", "line1", now), now)).toBeNull();
  });
  it("open a payslip for one person and a short time after the right answer", () => {
    const pass = passFor("line1", now);
    expect(passOpens(pass, "line1", now + (PASS_MINUTES - 1) * 60_000)).toBe(true);
    expect(passOpens(pass, "line1", now + (PASS_MINUTES + 1) * 60_000)).toBe(false);
    expect(passOpens(pass, "line2", now)).toBe(false);
    expect(passOpens(pass.replace("line1", "line2"), "line2", now)).toBe(false);
    expect(passOpens(undefined, "line1", now)).toBe(false);
    // The signature on the emailed link itself doesn't open it.
    const [body, sig] = shareToken("p", "ws1", "line1", now).split(".");
    expect(passOpens(`line1.${body}.${sig}`, "line1", now)).toBe(false);
  });
});

describe("the emails", () => {
  const base = { company: "Rao & Sons", party: "Ram <Stores>", number: "QT/1", date: "24 Dec 2026", amount: "₹1,200.00", dueDate: "10 Jan 2027", url: "https://x.test/share/a", days: 90, canReply: true };
  it("say what the date on a quotation or an order means", () => {
    const text = (kind: "QUOTATION" | "PURCHASE_ORDER" | "SALES_ORDER" | "DELIVERY_NOTE", label: string) => documentEmail({ ...base, kind, label }).text;
    expect(text("QUOTATION", "Quotation")).toContain("It is valid until 10 Jan 2027.");
    expect(text("PURCHASE_ORDER", "Purchase order")).toContain("We expect it by 10 Jan 2027. Please confirm that you can supply it.");
    expect(text("SALES_ORDER", "Sales order")).toContain("to be delivered by 10 Jan 2027");
    expect(text("DELIVERY_NOTE", "Delivery note")).toContain("goods worth ₹1,200.00");
    expect(documentEmail({ ...base, kind: "QUOTATION", label: "Quotation" })).toMatchObject({ subject: "Quotation QT/1 from Rao & Sons", html: expect.stringContaining("Ram &lt;Stores&gt;") });
  });
  it("tell an employee the month and what the link asks for", () => {
    const m = payslipEmail({ company: "Rao & Sons", employee: "Asha", month: "November 2026", lock: "DOB", url: "https://x.test/share/p", days: 90, canReply: false });
    expect(m.subject).toBe("Payslip for November 2026 - Rao & Sons");
    expect(m.text).toContain("asks for your date of birth");
  });
});
