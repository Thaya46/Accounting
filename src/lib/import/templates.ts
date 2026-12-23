/**
 * Excel templates for the spreadsheet imports. The first sheet has only the
 * headings, so nothing is imported by mistake; the second explains each column
 * and shows example rows.
 */
import { UQC } from "@/lib/accounting/invoice-math";
import { writeWorkbook, type WriteSheet } from "./xlsx";

export const TEMPLATE_KINDS = ["ledgers", "items", "bills", "vouchers"] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

const help = (columns: [string, string, string][], example: (string | number)[][], extra: (string | number)[][] = []): WriteSheet => ({
  name: "How to fill",
  widths: [22, 10, 90],
  rows: [["Column", "Required", "What to enter"], ...columns, [], ["Example rows (copy the style, not the data)"], ...example, ...(extra.length ? [[], ...extra] : [])],
});

export function templateWorkbook(kind: TemplateKind, info: { groups?: string[] } = {}) {
  if (kind === "ledgers") {
    const head = ["Name", "Group", "Code", "Opening balance", "Dr/Cr", "GSTIN", "PAN", "State", "Address", "Email", "Phone", "Interest rate %", "Bank name", "Notes", "Credit days", "Credit limit"];
    return {
      fileName: "BIZACC ledgers template.xlsx",
      content: writeWorkbook([
        { name: "Ledgers", rows: [head], widths: [28, 22, 14, 16, 8, 18, 13, 16, 32, 26, 14, 14, 18, 30, 12, 14], textColumns: [2, 5, 6, 10] },
        help(
          [
            ["Name", "Yes", "The ledger's name. Ledgers that already exist (same name) are left as they are."],
            ["Group", "Yes", "The group it sits under, as in Tally: Sundry Debtors, Sundry Creditors, Bank Accounts, Cash-in-Hand, Sales Accounts, Purchase Accounts, Direct Expenses, Indirect Expenses, Duties & Taxes, Capital Account, Fixed Assets, Secured Loans… or a group you made."],
            ["Code", "No", "Your code for the ledger (letters, digits and dashes). Left blank, one is made from the name."],
            ["Opening balance", "No", "The balance on the opening date you choose when uploading. Leave blank for income and expense ledgers."],
            ["Dr/Cr", "No", "Dr or Cr. Left blank, the balance is on the ledger's usual side (Dr for assets, Cr for liabilities and capital)."],
            ["GSTIN", "No", "15-character GSTIN. The state is taken from it."],
            ["PAN", "No", "10-character PAN."],
            ["State", "No", "State name (Tamil Nadu) or GST state code (33)."],
            ["Address, Email, Phone", "No", "Contact details for parties."],
            ["Interest rate %", "No", "Yearly interest charged on this party's overdue bills, such as 18."],
            ["Bank name", "No", "For bank accounts."],
            ["Notes", "No", "Anything else to remember about the ledger."],
            ["Credit days, Credit limit", "No", "For customers and suppliers: days they (or you) have to pay, and the most a customer may owe."],
          ],
          [
            head,
            ["Sharma Traders", "Sundry Debtors", "", 25000, "Dr", "", "", "Tamil Nadu", "12 Anna Salai, Chennai", "accounts@sharmatraders.example", "9840012345", 18, "", ""],
            ["Kumar Steels", "Sundry Creditors", "", 40000, "Cr", "", "", "Karnataka", "", "", "", "", "", ""],
            ["HDFC Current A/c", "Bank Accounts", "BANK-HDFC", 152000, "Dr", "", "", "", "", "", "", "", "HDFC Bank", ""],
            ["Office Rent", "Indirect Expenses", "", "", "", "", "", "", "", "", "", "", "", ""],
          ],
          info.groups?.length ? [["Groups in this workspace"], ...info.groups.map((g) => [g])] : [],
        ),
      ]),
    };
  }
  if (kind === "items") {
    const head = ["Name", "Item code", "Stock group", "Unit", "HSN/SAC", "GST rate %", "Sales rate", "Purchase rate", "Reorder level", "Valuation", "Opening quantity", "Opening rate", "Opening value", "Godown", "Barcode"];
    return {
      fileName: "BIZACC stock items template.xlsx",
      content: writeWorkbook([
        { name: "Stock items", rows: [head], widths: [30, 14, 18, 8, 11, 11, 12, 13, 13, 11, 16, 13, 14, 18, 16], textColumns: [1, 4, 14] },
        help(
          [
            ["Name", "Yes", "The item's name. Items that already exist (same name) are left as they are."],
            ["Item code", "No", "Your code or SKU. Must not repeat."],
            ["Stock group", "No", "A group such as Raw Materials or Finished Goods. New groups are added."],
            ["Unit", "Yes", "A GST unit code (see the list below) or a common name such as Nos, Pcs, Kg, Litre, Metre or Box."],
            ["HSN/SAC", "No", "4, 6 or 8 digits."],
            ["GST rate %", "No", "Such as 5, 12 or 18. Blank means 0."],
            ["Sales rate, Purchase rate", "No", "Default rates filled in on invoices and bills."],
            ["Reorder level", "No", "The quantity at which the item shows as low on stock."],
            ["Valuation", "No", "Average (weighted average cost) or FIFO. Blank means Average."],
            ["Opening quantity", "No", "Stock on hand on the opening date."],
            ["Opening rate / Opening value", "No", "The cost per unit, or the total value of the opening quantity."],
            ["Godown", "No", "Where the opening stock is. Blank means your main godown. New godowns are added."],
            ["Barcode", "No", "The code on the product's label, to scan at the POS counter. Must not repeat."],
          ],
          [
            head,
            ["Steel rod 12 mm", "SR-12", "Raw Materials", "KGS", "7214", 18, 72, 64, 500, "Average", 1200, 64, "", "Main Location", ""],
            ["Office chair", "", "Finished Goods", "Nos", "9401", 18, 4500, 3100, 5, "FIFO", 20, "", 62000, "", "8901234567890"],
          ],
          [["GST units"], ...Object.entries(UQC).map(([code, name]) => [code, "", name])],
        ),
      ]),
    };
  }
  if (kind === "bills") {
    const head = ["Party", "Bill number", "Bill date", "Due date", "Pending amount"];
    return {
      fileName: "BIZACC opening bills template.xlsx",
      content: writeWorkbook([
        { name: "Opening bills", rows: [head], widths: [32, 18, 13, 13, 16], textColumns: [1] },
        help(
          [
            ["Party", "Yes", "The customer's or supplier's ledger name or code. Import the ledgers first."],
            ["Bill number", "Yes", "Your invoice number, or the supplier's bill number."],
            ["Bill date", "Yes", "Day-month-year, such as 15-03-2026. On or before the opening date."],
            ["Due date", "No", "Left blank, the bill date plus the ledger's credit days."],
            ["Pending amount", "Yes", "What was still unpaid of the bill on the opening date, not its original total. Leave out advances: they are part of the opening balance, on account."],
          ],
          [
            head,
            ["Sharma Traders", "INV/25-26/0412", "10-03-2026", "09-04-2026", 15000],
            ["Sharma Traders", "INV/25-26/0430", "28-03-2026", "", 10000],
            ["Kumar Steels", "KS-1187", "21-02-2026", "23-03-2026", 40000],
          ],
        ),
      ]),
    };
  }
  const head = ["Date", "Voucher type", "Voucher no", "Ledger", "Debit", "Credit", "Narration"];
  return {
    fileName: "BIZACC vouchers template.xlsx",
    content: writeWorkbook([
      { name: "Vouchers", rows: [head], widths: [12, 14, 12, 30, 14, 14, 40], textColumns: [2] },
      help(
        [
          ["Date", "Yes", "Day-month-year, such as 01-04-2026. Leave it blank on a voucher's second and later lines."],
          ["Voucher type", "No", "Payment, Receipt, Contra, Journal, Sales or Purchase."],
          ["Voucher no", "No", "Lines with the same number are one voucher. Without numbers, lines are grouped until debits equal credits."],
          ["Ledger", "Yes", "The ledger's name or code. Ledgers BIZACC doesn't know are matched to yours on the next screen."],
          ["Debit, Credit", "Yes", "One amount per line. A voucher's debits must equal its credits. (An Amount column with Dr/Cr also works.)"],
          ["Narration", "No", "A description of the voucher."],
        ],
        [
          head,
          ["01-04-2026", "Payment", "1", "Office Rent", 15000, "", "Rent for April"],
          ["", "", "", "HDFC Current A/c", "", 15000, ""],
          ["02-04-2026", "Receipt", "1", "HDFC Current A/c", 25000, "", "Received from Sharma Traders"],
          ["", "", "", "Sharma Traders", "", 25000, ""],
          ["03-04-2026", "Journal", "1", "Depreciation", 3000, "", "Depreciation on furniture"],
          ["", "", "", "Furniture", "", 3000, ""],
        ],
      ),
    ]),
  };
}
