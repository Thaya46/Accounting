import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readWorkbook, SpreadsheetError, writeWorkbook } from "@/lib/import/xlsx";
import { findColumns, parseAmount, parseQuantity, readTable } from "@/lib/import/table";
import { LEDGER_COLUMNS } from "@/lib/import/masters";
import { vouchersFromTable } from "@/lib/import/voucher-sheet";
import { templateWorkbook } from "@/lib/import/templates";
import { parseStatement } from "@/lib/accounting/statement-parse";

const fixture = fs.readFileSync(path.join(__dirname, "..", "fixtures", "openpyxl-ledgers.xlsx"));
const text = (s: string) => new TextEncoder().encode(s);

describe("reading .xlsx", () => {
  it("reads a workbook saved by another program", () => {
    const sheets = readWorkbook(fixture);
    expect(sheets.map((s) => [s.name, s.hidden])).toEqual([
      ["Tally Ledgers", false],
      ["Hidden", true],
    ]);
    const rows = sheets[0].rows;
    expect(rows[0]).toEqual(["Ledger list exported 01-04-2026"]);
    expect(rows[1]).toEqual([]);
    expect(rows[2]).toEqual(["Name *", "Under", "Opening Balance", "Dr/Cr", "GSTIN/UIN", "State", "Mobile No", "Interest %"]);
    expect(rows[3]).toEqual(["Sharma Traders", "Sundry Debtors", "25000", "Dr", "", "Tamil Nadu", "9840012345", "0.18"]);
    expect(rows[4].slice(0, 6)).toEqual(["Kumar Steels", "Creditors", "40000.5", "Cr", "", "29"]);
    // 0.1 + 0.2 + 152000 is stored as 152000.30000000002.
    expect(rows[5][2]).toBe("152000.3");
    expect(rows[7].slice(0, 3)).toEqual(["Café   Ünïcode & <Co>", "Sundry Debtors", "1,25,000.00 Dr"]);
    // Dates come back as YYYY-MM-DD; booleans as TRUE; a formula without a saved value is blank.
    expect(rows[9].slice(0, 5)).toEqual(["2026-04-01", "date row", "2026-03-31", "TRUE", ""]);
  });

  it("reads back what it writes, and keeps text columns as text", () => {
    const book = writeWorkbook([
      { name: "Data: one/two", rows: [["Code", "Name", "Amount"], ["007", "A & B <c> \"d\"", 12.5], ["", null, -3], ["0401", "தமிழ்", 1e6]], textColumns: [0] },
      { name: "Second", rows: [["x"]] },
    ]);
    const [a, b] = readWorkbook(book);
    expect(a.name).toBe("Data  one two");
    expect(a.rows).toEqual([["Code", "Name", "Amount"], ["007", 'A & B <c> "d"', "12.5"], ["", "", "-3"], ["0401", "தமிழ்", "1000000"]]);
    expect(b.rows).toEqual([["x"]]);
  });

  it("explains files it can't read", () => {
    expect(() => readWorkbook(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]))).toThrow(/old \.xls/);
    expect(() => readWorkbook(text("hello there, not a zip"))).toThrow(SpreadsheetError);
    expect(() => readTable("statement.xls", text("binary\u0001junk"))).toThrow(/CSV or Excel/);
  });

  it("makes templates that read back with the right headings", () => {
    for (const kind of ["ledgers", "items", "vouchers"] as const) {
      const t = templateWorkbook(kind, { groups: ["Sundry Debtors"] });
      const [data, help] = readWorkbook(t.content);
      expect(data.rows).toHaveLength(1);
      expect(help.name).toBe("How to fill");
      expect(t.fileName).toMatch(/\.xlsx$/);
    }
    const table = readTable("t.xlsx", templateWorkbook("ledgers").content, /ledger/i);
    expect(findColumns(table.rows, LEDGER_COLUMNS)).toMatchObject({ at: 0 });
  });
});

describe("tables", () => {
  it("picks the first visible sheet with data and finds headings below a title", () => {
    const table = readTable("ledgers.xlsx", fixture);
    expect(table.sheet).toBe("Tally Ledgers");
    const found = findColumns(table.rows, LEDGER_COLUMNS);
    expect("at" in found && found.at).toBe(2);
    if ("at" in found) {
      expect(found.cols.name).toBe(0);
      expect(found.cols.group).toBe(1);
      expect(found.cols.gstin).toBe(4);
      expect(found.cols.phone).toBe(6);
      expect(found.cols.interest).toBe(7);
      expect(found.cols.code).toBe(-1);
    }
    expect(findColumns([["Ledger", "Amount"]], LEDGER_COLUMNS)).toEqual({ missing: ["Group"] });
  });

  it("reads CSV, HTML tables and Excel 2003 XML saved as .xls", () => {
    expect(readTable("a.csv", text("\uFEFFName,Group\n\"Shah, & Co\",Sundry Debtors\n")).rows).toEqual([["Name", "Group"], ["Shah, & Co", "Sundry Debtors"]]);
    const html = `<html><body><table><tr><th>Date</th><th>Narration</th><th>Withdrawal</th></tr>
      <tr><td>01/04/2026</td><td>NEFT&nbsp;TO <b>RENT</b></td><td>15,000.00</td></tr></table></body></html>`;
    expect(readTable("statement.xls", text(html)).rows).toEqual([["Date", "Narration", "Withdrawal"], ["01/04/2026", "NEFT TO RENT", "15,000.00"]]);
    const xml = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
      <Worksheet ss:Name="Statement"><Table><Row><Cell><Data ss:Type="String">Date</Data></Cell><Cell><Data ss:Type="String">Amount</Data></Cell></Row>
      <Row><Cell><Data ss:Type="DateTime">2026-04-02T00:00:00.000</Data></Cell><Cell ss:Index="3"><Data ss:Type="Number">250.5</Data></Cell></Row></Table></Worksheet></Workbook>`;
    expect(readTable("statement.xls", text(xml)).rows).toEqual([["Date", "Amount"], ["2026-04-02", "", "250.5"]]);
  });

  it("parses amounts the way people write them", () => {
    expect(parseAmount("1,25,000.00 Dr")).toEqual({ value: "125000.00", side: "DR" });
    expect(parseAmount("₹ 1,234.565")).toEqual({ value: "1234.57", side: null });
    expect(parseAmount("(500)")).toEqual({ value: "-500.00", side: null });
    expect(parseAmount("-75.5Cr")).toEqual({ value: "-75.50", side: "CR" });
    expect(parseAmount("Rs. 99")).toEqual({ value: "99.00", side: null });
    expect(parseAmount("-0")).toEqual({ value: "0.00", side: null });
    expect(parseAmount("abc")).toBeNull();
    expect(parseAmount("")).toBeNull();
    expect(parseQuantity("1,200.5")).toBe("1200.5");
    expect(parseQuantity("-3")).toBeNull();
  });

  it("lets bank statements come from Excel rows", () => {
    const rows = [["Txn Date", "Narration", "Debit", "Credit", "Balance"], ["2026-04-01", "NEFT RENT", "15000", "", "85000"], ["2026-04-02", "UPI FROM SHAH", "", "2500.5", "87500.5"]];
    const s = parseStatement(rows);
    expect(s.rows.map((r) => [r.date, r.amount])).toEqual([["2026-04-01", "-15000.00"], ["2026-04-02", "2500.50"]]);
  });
});

describe("vouchers from a sheet", () => {
  const source = { fileName: "daybook.xlsx", workspace: { ref: "WS-0001", code: "ABC", name: "ABC Ltd", currency: "INR" }, actor: { id: "u1", name: "Asha" } };
  const head = ["Date", "Vch Type", "Vch No.", "Particulars", "Debit", "Credit", "Narration"];

  it("groups Tally-style rows, where later lines of a voucher have no date", () => {
    const r = vouchersFromTable(
      {
        sheet: "Day Book",
        rows: [
          ["Day Book 1-Apr-2026 to 30-Apr-2026"],
          head,
          ["01-04-2026", "Payment", "1", "Office Rent", "15,000.00", "", "Rent for April"],
          ["", "", "", "HDFC Current A/c", "", "15,000.00", ""],
          ["01-04-2026", "Sales", "1", "Sharma Traders", "11800", "", ""],
          ["", "", "", "Sales", "", "10000", ""],
          ["", "", "", "Output CGST", "", "900", ""],
          ["", "", "", "Output SGST", "", "900", ""],
          ["", "", "", "", "", "", "Invoice to Sharma"],
          ["02-04-2026", "Payment", "1", "Bank Charges", "50", "", ""],
          ["", "", "", "HDFC Current A/c", "", "50", ""],
        ],
      },
      source,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.data.transactions;
    expect(t.map((x) => [x.transactionId, x.transactionDate, x.type, x.amount, x.journalLines.length])).toEqual([
      ["Payment/1", "2026-04-01", "expense", "15000.00", 2],
      ["Sales/1", "2026-04-01", "income", "11800.00", 4],
      ["Payment/1", "2026-04-02", "expense", "50.00", 2],
    ]);
    expect(t[0].description).toBe("Rent for April");
    expect(t[1].description).toBe("Invoice to Sharma");
    expect(t[2].description).toBe("Payment 1");
    expect(t[0].journalLines[1]).toMatchObject({ accountCode: "HDFC Current A/c", debit: "0.00", credit: "15000.00" });
    expect(t[0].notes).toBe("Imported from daybook.xlsx (Day Book), row 3");
    expect(r.data.workspace).toMatchObject({ workspaceId: "WS-0001", workspaceCode: "ABC", currency: "INR" });
  });

  it("without voucher numbers, closes a voucher once it balances", () => {
    const r = vouchersFromTable(
      {
        sheet: null,
        rows: [
          ["Date", "Ledger", "Amount", "Dr/Cr"],
          ["01/04/2026", "Rent", "1000", "Dr"],
          ["01/04/2026", "Cash", "1000", "Cr"],
          ["01/04/2026", "Travel", "300", "Dr"],
          ["01/04/2026", "Food", "200", "Dr"],
          ["01/04/2026", "Cash", "500", "Cr"],
        ],
      },
      source,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.transactions.map((x) => [x.type, x.amount, x.journalLines.map((l) => l.accountCode).join("+")])).toEqual([
      ["journal", "1000.00", "Rent+Cash"],
      ["journal", "500.00", "Travel+Food+Cash"],
    ]);
    // The same rows give the same ids, so a second upload is caught as a duplicate.
    const again = vouchersFromTable({ sheet: null, rows: [["Date", "Ledger", "Amount", "Dr/Cr"], ["01/04/2026", "Rent", "1000", "Dr"], ["01/04/2026", "Cash", "1000", "Cr"]] }, source);
    expect(again.ok && again.data.transactions[0].transactionId).toBe(r.data.transactions[0].transactionId);
    expect(r.data.transactions[0].transactionId).toMatch(/^XL-2026-04-01-[0-9a-f]{10}$/);
  });

  it("lists row problems instead of guessing", () => {
    const r = vouchersFromTable(
      {
        sheet: null,
        rows: [head, ["", "Payment", "9", "Rent", "100", "", ""], ["31-02-2026", "Payment", "1", "Rent", "100", "", ""], ["01-04-2026", "Payment", "2", "Rent", "abc", "", ""], ["01-04-2026", "Payment", "3", "Rent", "", "", ""], ["01-04-2026", "Payment", "4", "", "100", "", ""]],
      },
      source,
    );
    expect(r).toEqual({
      ok: false,
      errors: [
        { path: "Row 2", message: "The first line of a voucher needs a date." },
        { path: "Row 3", message: "“31-02-2026” isn't a date. Use day-month-year, such as 01-04-2026." },
        { path: "Row 4", message: "“abc” isn't an amount." },
        { path: "Row 5", message: "There's no amount for Rent." },
        { path: "Row 6", message: "The ledger is blank." },
      ],
    });
    expect(vouchersFromTable({ sheet: null, rows: [["Date", "Ledger", "Narration"]] }, source)).toMatchObject({ ok: false, errors: [{ message: /Debit and Credit columns/ }] });
  });
});
