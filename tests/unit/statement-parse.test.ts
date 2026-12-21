import { describe, expect, it } from "vitest";
import { csvRows, parseStatement, referenceTokens, statementAmount, statementDate } from "@/lib/accounting/statement-parse";

const HDFC = `HDFC BANK Ltd.,,,,,,
Statement of account,,,,,,
Account No :,50100012345678,,,,,
,,,,,,
Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
18/12/26,INTEREST PAID TILL 17-DEC-2026,,18/12/26,,"1,245.00","1,245.00"
21/12/26,"NEFT CR-ICIC0000123-BENGALURU RETAIL, PVT LTD",N355260012345,21/12/26,,"1,16,000.00","1,17,245.00"
21/12/26,CHQ PAID-MICR CTS-KUMAR BUILDERS,0000000000101,21/12/26,"39,200.00",,"78,045.00"
,,,,,,
STATEMENT SUMMARY :-,,,,,,
Opening Balance,Dr Count,Cr Count,Debits,Credits,Closing Bal,
0.00,1,2,"39,200.00","1,17,245.00","78,045.00",
`;

describe("bank statement CSV", () => {
  it("reads an HDFC export: finds the header under the bank's title rows and skips the summary", () => {
    const s = parseStatement(HDFC);
    expect(s.rows).toEqual([
      { date: "2026-12-18", description: "INTEREST PAID TILL 17-DEC-2026", reference: null, amount: "1245.00", balance: "1245.00" },
      { date: "2026-12-21", description: "NEFT CR-ICIC0000123-BENGALURU RETAIL, PVT LTD", reference: "N355260012345", amount: "116000.00", balance: "117245.00" },
      { date: "2026-12-21", description: "CHQ PAID-MICR CTS-KUMAR BUILDERS", reference: "0000000000101", amount: "-39200.00", balance: "78045.00" },
    ]);
    expect(s.skipped).toBe(3);
    expect(s.columns).toContain("Narration");
  });

  it("reads SBI's Txn Date / Debit / Credit layout with month names", () => {
    const sbi = `Txn Date\tValue Date\tDescription\tRef No./Cheque No.\tDebit\tCredit\tBalance
1 Dec 2026\t1 Dec 2026\tBY TRANSFER-UPI/CR/634512/ASHA\tTRANSFER FROM 5123\t\t2,500.00\t12,500.00
3 Dec 2026\t3 Dec 2026\tATM WDL-ANNA NAGAR\t\t1,000.00\t\t11,500.00`;
    expect(parseStatement(sbi).rows.map((r) => [r.date, r.amount, r.balance])).toEqual([
      ["2026-12-01", "2500.00", "12500.00"],
      ["2026-12-03", "-1000.00", "11500.00"],
    ]);
  });

  it("reads an amount column with a separate Dr/Cr column (Kotak) and newest-first order", () => {
    const kotak = `Sl. No.,Transaction Date,Value Date,Description,Chq / Ref No.,Amount,Dr / Cr,Balance,Dr / Cr
1,05-12-2026,05-12-2026,IMPS-RENT DEC,IMPS123,"15,000.00",DR,"40,000.00",CR
2,02-12-2026,02-12-2026,NEFT-ACME,UTR99,"55,000.00",CR,"55,000.00",CR`;
    const rows = parseStatement(kotak).rows;
    expect(rows.map((r) => [r.date, r.amount])).toEqual([
      ["2026-12-05", "-15000.00"],
      ["2026-12-02", "55000.00"],
    ]);
  });

  it("reads amounts with a Cr/Dr suffix when there is no Dr/Cr column", () => {
    const csv = `Date,Particulars,Amount,Balance
10/11/2026,Card payment,"2,000.00 Dr","8,000.00 Cr"
11/11/2026,Refund,150.00 Cr,"8,150.00 Cr"`;
    expect(parseStatement(csv).rows.map((r) => [r.amount, r.balance])).toEqual([
      ["-2000.00", "8000.00"],
      ["150.00", "8150.00"],
    ]);
  });

  it("refuses a file without the columns it needs", () => {
    expect(() => parseStatement("Name,Total\nA,1")).toThrow(/column headings/);
    expect(() => parseStatement("Date,Narration,Debit,Credit\nOpening,,,")).toThrow(/No transactions/);
  });
});

describe("statement cells", () => {
  it("reads day-first dates in the formats banks use", () => {
    expect(statementDate("21/12/26")).toBe("2026-12-21");
    expect(statementDate("21-12-2026")).toBe("2026-12-21");
    expect(statementDate("21.12.2026")).toBe("2026-12-21");
    expect(statementDate("21-Dec-2026")).toBe("2026-12-21");
    expect(statementDate("21 Sept 2026")).toBe("2026-09-21");
    expect(statementDate("2026-12-21")).toBe("2026-12-21");
    expect(statementDate("21/12/2026 10:42:01")).toBe("2026-12-21");
    expect(statementDate("31/02/2026")).toBeNull();
    expect(statementDate("Opening Balance")).toBeNull();
  });

  it("reads Indian-grouped amounts, brackets and signs", () => {
    expect(statementAmount("1,23,456.5")).toEqual({ value: "123456.50", side: null });
    expect(statementAmount("(250.00)")).toEqual({ value: "-250.00", side: null });
    expect(statementAmount("₹ 1,000.00 Cr")).toEqual({ value: "1000.00", side: "CR" });
    expect(statementAmount("")).toEqual({ value: "0", side: null });
    expect(statementAmount("abc")).toBeNull();
  });

  it("splits quoted cells with commas, quotes and line breaks", () => {
    expect(csvRows('a,"b, c","say ""hi""","two\nlines"\n1,2,3,4')).toEqual([
      ["a", "b, c", 'say "hi"', "two\nlines"],
      ["1", "2", "3", "4"],
    ]);
  });

  it("finds cheque numbers in narrations and references, without leading zeros", () => {
    expect([...referenceTokens("CLG CHQ DEP 445566 SBI", "0000000000101")].sort()).toEqual(["101", "445566"]);
    expect([...referenceTokens("Chq 000101")]).toEqual(["101"]);
    expect([...referenceTokens("Cheque no. 12")]).toEqual(["12"]);
  });
});
