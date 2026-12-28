import type { PermissionKey } from "@/lib/permissions";

/**
 * The help shown beside each screen and on the Help page. Names in **bold** are the words on the screen itself,
 * so change them here when a button or a card is renamed.
 */
export type HelpTopic = {
  id: string;
  title: string;
  area: HelpArea;
  /** Screens it belongs to, as paths inside a workspace. The longest one that fits the open page wins. */
  paths: string[];
  /** Where to do it, when that isn't the first of its paths. */
  href?: string;
  /** Shown to people with any of these permissions; to everyone when left out. */
  anyOf?: PermissionKey[];
  /** Only for people linked to an employee record. */
  employee?: boolean;
  about: string;
  steps?: string[];
  notes?: string[];
  /** Where the same thing is in TallyPrime. */
  tally?: string;
  /** Other words people may search for. */
  words?: string;
  see?: string[];
};

export const HELP_AREAS = ["Start here", "My own pages", "Everyday entries", "Sales and purchases", "Bank and payments", "GST and TDS", "Stock", "Payroll", "Reports and year end", "Data and settings"] as const;
export type HelpArea = (typeof HELP_AREAS)[number];

export const HELP: HelpTopic[] = [
  // ───────── Start here
  {
    id: "setup", title: "Setting up your business", area: "Start here", paths: ["/setup"], anyOf: ["SETTINGS_MANAGE"], words: "begin getting started first checklist new company",
    about: "The setup page lists what is worth doing before you rely on the books, and ticks each step off by itself once it is done.",
    steps: ["Open **Set up** in the menu.", "Do the steps from the top. Each one links to its screen.", "Press **Not needed** on anything that doesn't apply to you, such as GST or stock."],
    notes: ["Coming from Tally? Bring in your Tally data first: it fills in ledgers, opening balances and stock items for you."], tally: "Create Company, then F11 (Features)", see: ["import-tally", "settings", "users"],
  },
  {
    id: "dashboard", title: "Dashboard", area: "Start here", paths: ["/dashboard"], words: "home overview",
    about: "Where the business stands this financial year. People who can't see reports see their own entries here instead.",
    notes: ["Only posted entries count. Drafts and entries waiting for approval are left out.", "Leave requests and expense claims waiting for you show at the top."], see: ["reports", "approvals"],
  },
  {
    id: "keys", title: "Keyboard shortcuts", area: "Start here", paths: [], anyOf: ["TRANSACTION_CREATE", "TRANSACTION_VIEW"], words: "f4 f5 f6 f7 f8 f9 f1 f2 key shortcut function",
    about: "The keys you know from Tally work here when the cursor isn't in a box you are typing in.",
    steps: ["**F1** opens the help for the screen you are on.", "**F2** goes to a date in the Day Book.", "**F4** contra, **F5** payment, **F6** receipt and **F7** journal open a new entry.", "**F8** sales and **F9** purchase open Invoices and bills.", "**/** jumps to the search box."],
    notes: ["At the point of sale, F2 goes to the item search and F9 completes the sale."], tally: "The same keys, on the right-hand button bar", see: ["manual-entry", "billing"],
  },
  {
    id: "search", title: "Searching", area: "Start here", paths: ["/search"], anyOf: ["TRANSACTION_VIEW", "TRANSACTION_CREATE", "REPORTS_VIEW"], words: "find go to search bar results",
    about: "Looks through everything you can open in the workspace and shows what it finds by category: sales, purchases, receipts, bills, orders, customers, ledgers, stock, payroll and more.",
    steps: ["Type in the box at the top of any page and press Enter.", "Use a name, a number or an amount, such as “Rao”, “TXN-0012” or “5000”.", "Or ask in plain words, such as “sales today”, “expenses last month” or “overdue bills”.", "Choose a category above the results, or **See all**, for the full list."],
    notes: ["Dates can be today, yesterday, this week, last month, this quarter, a month name, or “from 1 Nov to 15 Nov”.", "Amounts can be “over 5,000”, “under 1 lakh” or “between 1,000 and 5,000”.", "If nothing is found for the dates you asked for, the latest matches from other dates are shown. If nothing has all your words, those with some of them are."], tally: "Go To (Alt+G)",
  },
  {
    id: "security", title: "Your password and two-step verification", area: "Start here", paths: ["/security", "/profile"], words: "mfa otp authenticator sign in login sessions password",
    about: "Your own sign-in: password, two-step verification with an authenticator app, and the devices you are signed in on.",
    steps: ["Open the menu under your name at the top right and choose **Security & MFA**."], notes: ["Workspace Admins always need two-step verification."],
  },

  // ───────── My own pages
  {
    id: "my-page", title: "My page", area: "My own pages", paths: ["/me", "/me/payslips"], employee: true, words: "employee salary slip staff payslip",
    about: "Your own payslips, leave and expense claims. Nobody you work with can see these pages; only the people who run payroll see the same details.",
    steps: ["**My payslips** has one for every month once salaries are posted. Open it to print it or save it as a PDF.", "If something in your details is wrong, tell whoever runs payroll. Only they can change it."], see: ["my-leave", "my-claims"],
  },
  {
    id: "my-leave", title: "Asking for leave", area: "My own pages", paths: ["/me/leave"], employee: true, words: "holiday casual sick earned absent day off",
    about: "What leave you have left, and the leave you asked for.",
    steps: ["Choose the kind of leave and the days. Weekly offs and holidays in between don't count.", "Press **Ask for this leave**. You get an email once it is decided.", "Plans changed? Cancel it here, as long as it hasn't begun."],
    notes: ["You can ask for more than you have left. Whoever decides sees that."],
  },
  {
    id: "my-claims", title: "Claiming expenses back", area: "My own pages", paths: ["/me/claims"], employee: true, words: "reimbursement travel bill receipt claim money back",
    about: "Send in what you spent for work, with a photo of each bill, and follow it until you are paid.",
    steps: ["Press **New claim** and say what it is for.", "Add each expense with its date and amount, and a photo or PDF of its bill.", "Press **Send the claim**. You get an email when it is approved, sent back or paid."],
    notes: ["Sent it too early? Open it and press **Take it back**, unless it was already reviewed."],
  },

  // ───────── Everyday entries
  {
    id: "ai-entry", title: "AI and voice entry", area: "Everyday entries", paths: ["/entry"], anyOf: ["TRANSACTION_CREATE"], words: "speak microphone hindi tamil smart type sentence",
    about: "Write or say what happened, and it becomes an entry for you to check.",
    steps: ["Type a sentence such as “paid 2,400 for diesel by cash”, or choose **Speak it**.", "Press **Analyze** and check the date, amount and ledgers. Answer any question it asks.", "Save it as a draft, or submit it."],
    notes: ["For invoices and bills with GST or items, use Invoices and bills instead."], see: ["manual-entry", "billing"],
  },
  {
    id: "manual-entry", title: "Entering a voucher", area: "Everyday entries", paths: ["/transactions/new"], anyOf: ["TRANSACTION_CREATE"], words: "payment receipt contra journal voucher expense income transfer emi loan memo",
    about: "One form for payments, receipts, contra and journal entries.",
    steps: ["Choose the kind: **Expense** is a payment, **Income** a receipt, **Transfer** a contra. **Loan EMI** splits principal and interest for you.", "Fill in the date, amount and category, and the bank or cash account.", "Post it, or submit it when your entries need approval."],
    notes: ["**Save as memo** keeps it for reference only. It is not in the books until you turn it into a voucher.", "Sales and purchases go in Invoices and bills, so GST and stock are worked out too."], tally: "Vouchers: F4, F5, F6 and F7", see: ["billing", "alter", "keys"],
  },
  {
    id: "transactions", title: "Finding and reading vouchers", area: "Everyday entries", paths: ["/transactions", "/daybook", "/transactions/mine"], anyOf: ["TRANSACTION_VIEW", "TRANSACTION_CREATE"], words: "day book list filter status draft posted",
    about: "The Day Book shows one day the way Tally does. All Transactions lists everything, with filters.",
    steps: ["Press **F2** to choose the day in the Day Book.", "In All Transactions, use **Filters** for dates, type, status, category or who entered it.", "Open a voucher to see its ledger postings, files, history and who approved it."], tally: "Display More Reports, Day Book", see: ["alter"],
  },
  {
    id: "alter", title: "Correcting a posted voucher", area: "Everyday entries", paths: ["/transactions/*"], anyOf: ["TRANSACTION_VIEW", "TRANSACTION_CREATE"], words: "edit change delete wrong mistake reverse cancel alteration",
    about: "Two ways to put a mistake right. Both keep the history of what was there before.",
    steps: ["**Alter** changes the voucher and keeps its number. You give a reason, and the old version stays in its history.", "**Reverse** cancels it with an opposite entry. Use it when the whole voucher was wrong."],
    notes: ["A voucher can't be altered in a closed period, once GST returns it belongs to are filed, or when another part of BIZACC made it, such as payroll. The page says which.", "Drafts can simply be edited."], tally: "Enter on the voucher (Alteration), or Alt+X to cancel", see: ["period-lock"],
  },
  {
    id: "approvals", title: "Approving entries", area: "Everyday entries", paths: ["/approvals"], anyOf: ["TRANSACTION_APPROVE"], words: "reject limit second approval waiting verify email reminder",
    about: "Entries that need someone's approval before they reach the books.",
    steps: ["Open an entry to check it with its bill.", "Approve it, or reject it with a reason. Whoever entered it can correct it and send it again."],
    notes: ["You get an email when something waits for you, and each morning while it still does. Whoever entered it gets one when it is approved or rejected. An admin can turn these emails off in Workspace Settings.", "The limits are in Workspace Settings: approval for everything, from an amount, and a second person from a higher amount.", "Supplier payments made together are reviewed together, on their own page."], see: ["settings", "supplier-payments"],
  },

  // ───────── Sales and purchases
  {
    id: "billing", title: "Invoices and bills", area: "Sales and purchases", paths: ["/billing"], anyOf: ["TRANSACTION_VIEW"], words: "sales purchase gst invoice bill receipt payment outstanding customer supplier print whatsapp email",
    about: "Invoice customers, enter supplier bills, and match money in and out to the invoices it settles.",
    steps: ["Choose the customer or supplier. That decides whether it is a sales invoice or a purchase bill.", "Pick your GSTIN and the place of supply, then add the items. GST is worked out from them.", "Save it, then print it, email it or send it on WhatsApp from its page.", "When money comes or goes, choose **Receipt or payment** and tick the invoices it is for."],
    notes: ["A customer missing from the list? Add their ledger in Chart of Accounts first.", "The invoice number is given for you. Its prefix is in Workspace Settings, Invoice details."], tally: "Vouchers: F8 (Sales) and F9 (Purchase), with bill-by-bill details", see: ["ledgers", "credit-notes", "orders", "scan"],
  },
  {
    id: "credit-notes", title: "Credit and debit notes", area: "Sales and purchases", paths: ["/billing/notes"], anyOf: ["TRANSACTION_VIEW"], words: "return goods returned discount reduce invoice",
    about: "For goods returned, or a price lowered after the invoice was made.",
    steps: ["Choose the invoice or bill it is against and press **Continue**.", "Leave the lines and quantities that were returned, give a reason, and save."],
    notes: ["A sales invoice gets a credit note, a supplier's bill a debit note. GST, stock and what is still owed follow."], tally: "Alt+F6 (Credit Note) and Alt+F5 (Debit Note)",
  },
  {
    id: "recurring", title: "Recurring invoices", area: "Sales and purchases", paths: ["/billing/recurring"], anyOf: ["TRANSACTION_VIEW"], words: "repeat monthly rent retainer automatic subscription",
    about: "Rent, retainers or maintenance: invoices that repeat, made for you when they fall due.",
    steps: ["Make the first invoice as usual, then choose it under **Repeat an invoice**.", "Say how often, from when, and when it ends.", "Tick **Make it by itself on the day** to have it posted, and emailed if you like, without asking."],
    notes: ["Without that tick, due invoices wait here for you to make them."],
  },
  {
    id: "scan", title: "Bills from photos and PDFs", area: "Sales and purchases", paths: ["/billing/scan"], anyOf: ["TRANSACTION_CREATE"], words: "scan ocr camera upload receipt read automatically",
    about: "Photograph or upload supplier bills, then turn each into an entry with the file attached.",
    steps: ["Press **Choose files**, or **Take a photo** on a phone.", "Open a bill. The form is beside the picture; check what was read, or type it in.", "Save it. The file stays with the voucher."],
    notes: ["Reading bills automatically needs an AI key on the server. Without it you type the details yourself beside the picture."],
  },
  {
    id: "print-several", title: "Printing many documents at once", area: "Sales and purchases", paths: ["/billing/print"], anyOf: ["TRANSACTION_VIEW"], words: "bulk pdf multi print",
    about: "Print or save a whole period's invoices, notes, receipts or payments in one go.",
    steps: ["Choose the kind of document and the dates, and press **Show**.", "Tick the ones you want and open them. In the print window you can also choose Save as PDF."], tally: "Print (Alt+P), several vouchers",
  },
  {
    id: "orders", title: "Quotes, orders and delivery notes", area: "Sales and purchases", paths: ["/orders"], anyOf: ["TRANSACTION_VIEW"], words: "quotation sales order purchase order challan grn receipt note pending",
    about: "What comes before an invoice or a bill, and what is still to be delivered, received or billed.",
    steps: ["Choose the kind at the top and make a new one.", "From its page, turn a quotation into an order, an order into a delivery note, and that into an invoice. What was already done is carried over."],
    notes: ["They don't change what anyone owes. Delivery and receipt notes do move stock, and the invoice or bill made from them doesn't move it again."], tally: "Order Vouchers and Inventory Vouchers",
  },
  {
    id: "collections", title: "Collecting overdue money", area: "Sales and purchases", paths: ["/collections"], anyOf: ["REPORTS_VIEW"], words: "reminder statement late payment interest dunning receivable",
    about: "Customers with invoices past their due date.",
    steps: ["Press **Remind** to email a customer the list of their unpaid bills.", "**Statement** prints their account.", "On **Interest on late payment** you can work out interest and charge it as a bill of its own."],
    notes: ["Reminders go to the email in the customer's ledger. Due dates come from the credit days there."], tally: "Statements of Accounts, Outstandings, and Reminder Letters", see: ["ledgers"],
  },
  {
    id: "pos", title: "Point of sale", area: "Sales and purchases", paths: ["/pos"], anyOf: ["TRANSACTION_CREATE"], words: "counter shop cash upi barcode scanner receipt retail",
    about: "Quick bills at a shop counter: scan, take cash, card or UPI, and print a receipt.",
    steps: ["Set it up once under **Counter settings**: the ledgers, the GSTIN, and where cash, card and UPI money goes.", "Scan a barcode or press F2 to find an item, then set the quantity.", "Enter how it was paid and press F9 to finish."],
    notes: ["**Today's bills** shows what the counter took, to count the drawer against. A wrong bill can be cancelled there."], tally: "A Sales voucher type with POS invoicing on",
  },

  // ───────── Bank and payments
  {
    id: "banking", title: "Bank statements", area: "Bank and payments", paths: ["/banking"], anyOf: ["ACCOUNTS_MANAGE"], words: "reconciliation brs upload excel csv match charges",
    about: "Upload your bank's statement and match it with the books.",
    steps: ["Download the statement from net banking as Excel or CSV.", "Choose the account and press **Upload and match**.", "Lines found in the books are matched. For the rest, press **Make entry** or **Match**, or ignore them.", "Then press **Reconcile matched lines**."], tally: "Banking, Bank Reconciliation",
  },
  {
    id: "supplier-payments", title: "Paying many suppliers at once", area: "Bank and payments", paths: ["/supplier-payments"], anyOf: ["TRANSACTION_VIEW"], words: "neft bulk bank file vendor payment batch",
    about: "Choose the bills due, have them approved, and pay every supplier with one file for your bank.",
    steps: ["Add each supplier's account under **Suppliers' bank accounts**, and your bank's columns under **Bank file layouts**.", "Press **Pay suppliers**, tick the bills and save.", "Once approved and posted, make the bank file and upload it to your bank's website.", "Come back and press **It was sent**. You can then tell the suppliers by email."],
    notes: ["The file doesn't move money by itself. You approve it at your bank as usual.", "A payment the bank returned can be marked on the same page."], tally: "Banking, e-Payments", see: ["approvals"],
  },
  {
    id: "cheques", title: "Cheques", area: "Bank and payments", paths: ["/cheques"], anyOf: ["TRANSACTION_VIEW"], words: "pdc post dated bounce cheque printing deposit clear",
    about: "Cheques issued and received, post-dated ones included, until they clear or bounce.",
    steps: ["Record a cheque with **Cheque issued** or **Cheque received**.", "Mark it deposited, cleared or bounced when that happens. The entries follow.", "Add your cheque book to have the next number filled in, and set the printing layout to print on your bank's leaf."], tally: "Banking, Cheque Register and Cheque Printing",
  },
  {
    id: "claims", title: "Reviewing expense claims", area: "Bank and payments", paths: ["/claims"], anyOf: ["TRANSACTION_VIEW"], words: "reimbursement employee travel approve pay back",
    about: "What employees spent for the business and claim back. They send claims from their own page.",
    steps: ["Open a claim and compare each expense with its bill.", "Choose the ledger for each line, lower an amount if needed, and approve. Or send the claim back with a reason.", "After you have paid them, record it on the claim. Several claims of one person can go in one payment."],
    notes: ["Approved claims are owed under **Staff claims payable** until they are paid.", "To claim the GST on a bill, enter that bill as a purchase and approve 0 for it here.", "Nobody but a Workspace Admin can review their own claim."], see: ["employees"],
  },
  {
    id: "forex", title: "Foreign currency", area: "Bank and payments", paths: ["/forex"], anyOf: ["TRANSACTION_POST", "REPORTS_VIEW"], words: "usd dollar exchange rate gain loss revaluation export import",
    about: "At the end of a month or year, bring balances in other currencies to the day's rate and book the gain or loss.",
    steps: ["Enter the closing rate of each currency and press **Preview**.", "Check the gain or loss, then press **Post revaluation**."], notes: ["Gains and losses on invoices are booked by themselves when they are paid."], tally: "The journal for Unadjusted Forex Gain/Loss",
  },

  // ───────── GST and TDS
  {
    id: "gst", title: "GST returns: GSTR-1 and GSTR-3B", area: "GST and TDS", paths: ["/gst"], anyOf: ["DATA_EXPORT", "SETTINGS_MANAGE", "REPORTS_VIEW"], words: "gstin return json portal b2b b2c hsn composition cmp-08",
    about: "Your GST registrations, and each month's GSTR-1 and GSTR-3B worked out from your invoices and bills.",
    steps: ["Add your GSTIN once under **Your GST registrations**.", "Choose the month and look at what is under **To review**.", "Download the **Portal JSON** and upload it on the GST portal.", "When it is filed, mark GSTR-1 as filed here, so that month's sales can't change by mistake."],
    notes: ["BIZACC prepares the files; you file them yourself on the GST portal.", "A composition business chooses its scheme here and gets CMP-08 and GSTR-4 instead."], tally: "Display More Reports, GST Reports, GSTR-1 and GSTR-3B", see: ["gst-payment", "gstr-2b"],
  },
  {
    id: "gst-payment", title: "Paying GST and filing GSTR-3B", area: "GST and TDS", paths: ["/gst/payment"], anyOf: ["DATA_EXPORT", "SETTINGS_MANAGE", "REPORTS_VIEW"], words: "input tax credit itc set off challan rule 42 rule 37 late fee gstr-3b json download upload portal offline",
    about: "What you owe for the month, the credit to set against it, and what is left to pay in cash.",
    steps: ["Check the tax owed and the input credit, with any credit that has to be reversed.", "To save typing, use **Download GSTR-3B** and upload the file on the GST portal under **Prepare Offline**. Check every figure there.", "Pay the challan and file on the GST portal.", "Record the filing here. The books then show the credit used and the cash paid."],
    notes: ["The portal fills the sales tables itself from GSTR-1. If it refuses the full file, use **Without the sales tables**.", "The file is offered once the month or quarter is over, and until you record the return as filed."], tally: "A payment voucher with Stat Payment details", see: ["gst"],
  },
  {
    id: "gstr-2b", title: "Matching GSTR-2B", area: "GST and TDS", paths: ["/gst/2b"], anyOf: ["DATA_EXPORT", "SETTINGS_MANAGE", "REPORTS_VIEW"], words: "itc input credit supplier not filed mismatch 2a",
    about: "Compares what your suppliers reported to GST with the bills you entered, so you claim the right credit.",
    steps: ["Download GSTR-2B from the GST portal and import it here.", "Look at **Amounts differ** and **Not in your books** first.", "Bills under **Not in any GSTR-2B yet** need a call to the supplier."], tally: "GSTR-2B Reconciliation",
  },
  {
    id: "e-invoice", title: "E-invoices and e-way bills", area: "GST and TDS", paths: ["/gst/einvoice", "/gst/ewaybill"], anyOf: ["DATA_EXPORT", "SETTINGS_MANAGE", "REPORTS_VIEW"], words: "irn qr irp transport vehicle eway",
    about: "Makes the files for the e-invoice and e-way bill portals, and keeps the numbers they give back.",
    steps: ["Download the file and upload it on the portal.", "Record the IRN or the e-way bill number here. The IRN and its QR code then print on the invoice.", "For an e-way bill, enter the transport details on the invoice first."],
    notes: ["Goods worth more than ₹50,000 need an e-way bill before they move."], tally: "Exchange, Send for e-Invoicing and e-Way Bill",
  },
  {
    id: "gst-imports", title: "Imports: bills of entry", area: "GST and TDS", paths: ["/gst/imports"], anyOf: ["DATA_EXPORT", "SETTINGS_MANAGE", "REPORTS_VIEW"], words: "customs duty igst import port sez",
    about: "Record the customs bill of entry for goods you import, with the duty and the IGST paid on it.",
    steps: ["Enter the number, date, port code and assessable value from the bill of entry.", "Link it to the foreign supplier's bill.", "Say how the duty was paid and press **Record bill of entry**."],
  },
  {
    id: "gst-annual", title: "GST annual return", area: "GST and TDS", paths: ["/gst/annual"], anyOf: ["DATA_EXPORT", "SETTINGS_MANAGE", "REPORTS_VIEW"], words: "gstr-9 gstr-9c gstr-4 yearly reconciliation",
    about: "The tables of GSTR-9, and GSTR-9C or GSTR-4 where they apply, worked out for the year.",
    steps: ["Choose the year and check each table.", "Download the tables and copy them into the return on the GST portal."], notes: ["**Not worked out here** lists the tables you have to fill in yourself."], tally: "GST Annual Computation",
  },
  {
    id: "tds", title: "TDS and TCS", area: "GST and TDS", paths: ["/tds"], anyOf: ["TRANSACTION_VIEW"], words: "tax deducted source challan 194 section quarterly return 26q 24q certificate pan tan",
    about: "Tax you deducted on bills and salaries, collected on sales, or that customers deducted from you.",
    steps: ["Choose the section when you enter a bill. The tax is worked out from it.", "Each month, press **Deposit** and record the challan: BSR code, date and serial number.", "Each quarter, download the return data from here."],
    notes: ["A supplier or employee without a PAN is taxed at a higher rate. They are listed under **PAN missing**.", "Rates and limits are on **Sections and rates**."], tally: "Display More Reports, TDS Reports", see: ["payroll-tax"],
  },

  // ───────── Stock
  {
    id: "inventory", title: "Stock summary", area: "Stock", paths: ["/inventory"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], words: "inventory quantity value closing stock godown",
    about: "What you have in stock and what it is worth, for any period.",
    steps: ["Add your items under **Stock items**.", "Pick them on invoices and bills. Stock goes in and out by itself.", "**Negative stock** means more was sold than came in: a bill is probably missing."], tally: "Stock Summary", see: ["items", "stock-counts"],
  },
  {
    id: "items", title: "Stock items and opening stock", area: "Stock", paths: ["/inventory/items"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], words: "product barcode hsn unit rate opening quantity group batch serial expiry",
    about: "The goods you buy, keep and sell by quantity.",
    steps: ["Add an item with its unit, HSN code, GST rate and prices.", "Open the item and enter its **Opening stock**.", "Have many? Import them from Excel on the Import page, under **Stock items**."],
    notes: ["Items can be kept by batch with expiry dates, or by serial number. Decide before the item is first used."], tally: "Create, Stock Item", see: ["import"],
  },
  {
    id: "godowns", title: "Godowns and stock journals", area: "Stock", paths: ["/inventory/godowns", "/inventory/journal"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], words: "warehouse location transfer move damaged write off",
    about: "The places you keep stock, and moving goods between them.",
    steps: ["Add each warehouse, shop or branch under **Godowns**.", "Use **New stock journal** to move stock, or to take out what was lost or damaged."], tally: "Create, Godown, and the Stock Journal (Alt+F7)",
  },
  {
    id: "stock-counts", title: "Counting stock", area: "Stock", paths: ["/inventory/counts"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], words: "physical stock verification audit difference",
    about: "Count what is really there, see where it differs from the books, and correct them in one go.",
    steps: ["Start a count for a godown.", "Fill in the sheet on a phone, with a scanner, or on paper. You can save and go on later.", "Press **Finish** to see what is missing or extra, and correct the books."], tally: "Physical Stock voucher",
  },
  {
    id: "manufacture", title: "Manufacturing", area: "Stock", paths: ["/inventory/manufacture", "/inventory/bom"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], words: "bom production raw material finished goods by-product scrap",
    about: "Turn components into goods you make, valued at what went into them.",
    steps: ["Set up a bill of materials: the components one batch uses, by-products and other costs.", "Press **Make** for each batch. Components leave stock and the goods come in."], tally: "Bill of Materials and the Manufacturing Journal",
  },
  {
    id: "job-work", title: "Job work", area: "Stock", paths: ["/inventory/job-work"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], words: "itc-04 job worker challan processing send material",
    about: "Goods sent to someone else to be worked on, without GST, until they come back.",
    steps: ["Press **Send for job work** and print the delivery challan.", "When goods come back, open the challan and use **Receive back**.", "**ITC-04** has the data for the return."], tally: "Job Work Out Order, Material Out and Material In",
  },
  {
    id: "prices", title: "Price lists", area: "Stock", paths: ["/inventory/prices"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], words: "wholesale retail price level discount quantity",
    about: "Different prices for different customers, such as wholesale and retail.",
    steps: ["Add a price level and enter its prices, with quantity breaks if you like.", "Put customers on the level. Their invoices then use those prices."], tally: "Price Levels and Price List",
  },
  {
    id: "stock-reports", title: "Batches, serial numbers, ageing and reorder", area: "Stock", paths: ["/inventory/batches", "/inventory/serials", "/inventory/ageing", "/inventory/reorder"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], words: "expiry old stock reorder level minimum",
    about: "What expires soon, where a unit went, what has been lying for long, and what to buy.",
    notes: ["**Reorder** counts open purchase and sales orders too. Give items a reorder level first.", "**Ageing** takes stock as going out oldest first."], tally: "Statements of Inventory",
  },

  // ───────── Payroll
  {
    id: "payroll", title: "Running the monthly payroll", area: "Payroll", paths: ["/payroll"], anyOf: ["PAYROLL_MANAGE"], words: "salary pay run pf esi pt professional tax payslip wages",
    about: "Work out salaries, book them, pay them and send payslips.",
    steps: ["Start a pay run for the month. Days without pay come from attendance.", "Open an employee to change the days, TDS or a one-off amount.", "Press **Post the salaries** to book them.", "Pay through the bank with one file, or record the payment. Then email or print the payslips.", "The PF and ESI files for the portals are under **Files**."], tally: "Payroll Vouchers and Payroll Reports", see: ["attendance", "employees", "payroll-tax"],
  },
  {
    id: "employees", title: "Employees and their logins", area: "Payroll", paths: ["/payroll/employees"], anyOf: ["PAYROLL_MANAGE"], words: "staff add employee salary structure login invite uan",
    about: "Everyone on the payroll, with their salary, PF, ESI and bank details.",
    steps: ["Add an employee with the joining date and the monthly amounts.", "Press **Give a login** so they can see their own payslips, ask for leave and claim expenses.", "When someone leaves, use **Gratuity and leaving** for the final settlement."],
    notes: ["A login alone shows nobody else's data. What else a person can do is set in Users & Roles.", "Inviting someone new needs the permission to manage users."], tally: "Create, Employee, and Pay Heads", see: ["claims", "attendance"],
  },
  {
    id: "attendance", title: "Attendance and leave", area: "Payroll", paths: ["/payroll/attendance"], anyOf: ["PAYROLL_MANAGE"], words: "leave request holiday weekly off absent balance casual sick earned approve",
    about: "Who was away, what leave they have left, and the requests waiting for you.",
    steps: ["Set weekly offs, holidays and kinds of leave once, under **Holidays and kinds of leave**.", "Enter opening balances under **Leave balances**.", "Decide requests under **Leave requests**. Approved leave goes on the month sheet.", "Mark other absences on the month sheet. Everyone counts as at work unless marked."],
    notes: ["A draft pay run follows the sheet. Once salaries are posted, that month's days without pay can't change."], tally: "Attendance vouchers",
  },
  {
    id: "bonus", title: "Yearly bonus", area: "Payroll", paths: ["/payroll/bonus"], anyOf: ["PAYROLL_MANAGE"], words: "bonus act 8.33 diwali",
    about: "The statutory bonus for the year, worked out for each employee from their posted salaries.",
    steps: ["Choose the rate and check each employee.", "Book the provision, then pay it on its own or with a month's salaries."], see: ["payroll"],
  },
  {
    id: "gratuity", title: "Gratuity and leaving", area: "Payroll", paths: ["/payroll/gratuity"], anyOf: ["PAYROLL_MANAGE"], words: "final settlement resignation retire full and final",
    about: "What gratuity is owed for service so far, and the final settlement when someone leaves.",
    steps: ["Choose the employee, the last day and the reason, and press **Work out**.", "Check gratuity and unused leave, and choose the month's salaries it is paid with."],
  },
  {
    id: "payroll-tax", title: "Income tax on salaries", area: "Payroll", paths: ["/payroll/tax", "/tds/salary"], anyOf: ["PAYROLL_MANAGE"], words: "tds 24q form 16 declaration regime 80c hra",
    about: "Each employee's tax for the year, and how much to deduct every month.",
    steps: ["Enter what each employee declared under **Declaration**.", "The monthly TDS in the pay run follows from it.", "Deposit it, and find the quarterly return data under TDS and TCS, **TDS on salaries**."], notes: ["Everyone is on the new tax regime unless they chose the old one."], see: ["tds"],
  },
  {
    id: "payroll-settings", title: "Payroll settings", area: "Payroll", paths: ["/payroll/settings"], anyOf: ["PAYROLL_MANAGE"], words: "pf ceiling esi code pay head component allowance deduction bank file layout",
    about: "PF, ESI and professional tax, the parts of a salary, and the columns of your bank's payment file.",
    steps: ["Choose your state for professional tax, and add your PF and ESI codes.", "Add your own earnings and deductions under **Pay components**.", "Copy your bank's columns under **File layouts** to pay everyone with one file."], tally: "Payroll Statutory Details and Pay Heads",
  },

  // ───────── Reports and year end
  {
    id: "reports", title: "Reports", area: "Reports and year end", paths: ["/reports"], anyOf: ["REPORTS_VIEW"], words: "profit loss balance sheet trial balance cash flow ledger outstanding ratio register",
    about: "Profit and loss, balance sheet, trial balance, cash flow, ledgers and more, made from posted entries only.",
    steps: ["Choose a report, then the period or the date.", "Click an amount to see the entries behind it.", "**Download CSV** opens in Excel; **Print** can also save a PDF."], notes: ["Something missing? It may still be a draft or waiting for approval."], tally: "Balance Sheet, Profit & Loss A/c, Trial Balance", see: ["schedule-iii", "outstanding"],
  },
  {
    id: "outstanding", title: "Who owes what", area: "Reports and year end", paths: ["/reports/bills-receivable", "/reports/bills-payable"], anyOf: ["REPORTS_VIEW"], words: "receivable payable bill by bill ageing due customer supplier",
    about: "Unpaid invoices and bills, by customer or supplier, with how late each is.",
    notes: ["A payment lowers a bill only when it is matched to it. Do that with **Receipt or payment** in Invoices and bills.", "Unpaid bills from before you started here are added on the party's ledger, with **Enter it bill by bill**."], tally: "Statements of Accounts, Outstandings", see: ["collections", "billing"],
  },
  {
    id: "schedule-iii", title: "Schedule III statements", area: "Reports and year end", paths: ["/reports/schedule-iii"], anyOf: ["REPORTS_VIEW"], words: "company act balance sheet notes mca eps",
    about: "For companies: balance sheet, profit and loss and notes in the Companies Act format, with last year beside this year.",
    steps: ["Choose the year and the unit for the figures.", "Use **Change headings** if your accountant wants a ledger under another heading."], notes: ["Your books and other reports don't change."],
  },
  {
    id: "msme", title: "Paying small suppliers on time", area: "Reports and year end", paths: ["/reports/msme"], anyOf: ["REPORTS_VIEW"], words: "msme udyam 45 days 43b(h) form 1 interest micro small",
    about: "Bills from micro and small suppliers that must be paid within 15 or 45 days, and what a late one costs.",
    steps: ["Open the supplier's ledger in Chart of Accounts and fill in **MSME (Udyam) registration**.", "Their bills then show here with the last day to pay."],
  },
  {
    id: "assets", title: "Fixed assets", area: "Reports and year end", paths: ["/assets"], anyOf: ["REPORTS_VIEW", "ACCOUNTS_MANAGE"], words: "depreciation machinery vehicle computer register sold scrapped block income tax",
    about: "A register of what the business owns for years, with its cost, useful life and depreciation.",
    steps: ["Enter the purchase as a bill to a fixed asset ledger, then press **Add it** in the register.", "For assets you already had, enter the depreciation so far.", "Sold or scrapped? Open the asset and say what happened."], notes: ["Depreciation is booked from Year-end closing."], see: ["year-end"],
  },
  {
    id: "budgets", title: "Budgets and schedules", area: "Reports and year end", paths: ["/planning"], anyOf: ["REPORTS_VIEW"], words: "target variance plan monthly prepaid",
    about: "Monthly targets for income and expenses, and entries that repeat every month.",
    steps: ["Set a target for an account and compare it with what was booked.", "Add a schedule for something like prepaid insurance, then press **Create due drafts** each month."], tally: "Budgets",
  },
  {
    id: "cost-centres", title: "Projects and cost centres", area: "Reports and year end", paths: ["/dimensions"], anyOf: ["REPORTS_VIEW"], words: "branch department job profit split",
    about: "See which job, branch or department makes money.",
    steps: ["Add your projects and cost centres.", "Assign vouchers to them here or on each voucher, where one can also be split over several.", "Choose the period to see the profit of each."], tally: "Cost Centres",
  },
  {
    id: "year-end", title: "Closing the year", area: "Reports and year end", paths: ["/year-end"], anyOf: ["SETTINGS_MANAGE", "TRANSACTION_POST", "REPORTS_VIEW"], words: "31 march new financial year depreciation transfer profit capital carry forward",
    about: "Four steps to finish a financial year. Balances carry forward by themselves, so there is no new company to make.",
    steps: ["Sort out what **Check the year** lists.", "Book depreciation.", "Transfer the profit to capital or reserves.", "Close the year so its entries can't change."], notes: ["You can enter the new year's vouchers before the old one is closed.", "A closed year can be reopened, with a reason."], tally: "Changing the period, or splitting the company data", see: ["period-lock", "assets"],
  },

  // ───────── Data and settings
  {
    id: "ledgers", title: "Ledgers", area: "Data and settings", paths: ["/accounts"], anyOf: ["ACCOUNTS_MANAGE", "REPORTS_VIEW"], words: "chart of accounts customer supplier bank ledger group create opening balance gstin credit limit",
    about: "Every ledger in your books: banks, customers, suppliers, income, expenses and the rest.",
    steps: ["Press **New account**. For a customer choose type Asset and subtype Receivable; for a supplier, type Liability and subtype Payable.", "Add their GSTIN, address, email and credit days. Invoices, reminders and due dates use them.", "Open a ledger to set its opening balance. For a customer or supplier, **Enter it bill by bill** adds what was still unpaid."],
    notes: ["Ledgers aren't deleted. One you no longer use can be made inactive.", "Have many? Import them from Excel on the Import page."], tally: "Create, Ledger", see: ["import", "contacts"],
  },
  {
    id: "contacts", title: "Customers and vendors", area: "Data and settings", paths: ["/contacts"], anyOf: ["ACCOUNTS_MANAGE"], words: "party name vendor list",
    about: "Names you can put on quick entries, such as a shop you paid in cash.",
    notes: ["For invoices, bills and what someone owes, a person or company needs a ledger. Add that in Chart of Accounts."], see: ["ledgers"],
  },
  {
    id: "categories", title: "Categories", area: "Data and settings", paths: ["/categories"], anyOf: ["ACCOUNTS_MANAGE"], words: "expense income kind keywords",
    about: "Everyday names for income and expenses, such as Travel. Each one leads to a ledger, so nobody has to know accounting to make an entry.",
    steps: ["Add a category and choose its ledger.", "Add keywords, such as “taxi, bus”, so AI entry picks it."], notes: ["Employees choose from the expense categories in their claims."],
  },
  {
    id: "import-tally", title: "Moving from Tally", area: "Data and settings", paths: [], href: "/import?tab=tally", anyOf: ["DATA_IMPORT"], words: "migrate xml tallyprime transfer old data opening",
    about: "Brings in your ledgers with opening balances and unpaid bills, stock items with opening stock, and vouchers.",
    steps: ["In Tally, export the masters and the Day Book as XML.", "Open Import, **From Tally**, and bring in the ledgers and stock items first.", "Then import the vouchers. Each row is checked and shown before anything is created.", "Compare the trial balance here with the one in Tally."],
    notes: ["Starting part-way through the year? Export the masters with closing balances as opening balances and leave out the earlier vouchers."], tally: "Export (Alt+E), Masters and Transactions, format XML",
  },
  {
    id: "import", title: "Importing from Excel", area: "Data and settings", paths: ["/import"], anyOf: ["DATA_IMPORT"], words: "csv upload template bulk ledgers items vouchers opening bills",
    about: "Bring in vouchers, ledgers, opening bills or stock items from Excel, CSV, Tally XML or a BIZACC export.",
    steps: ["Choose what to import at the top and download the **Excel template**.", "Fill it in and upload it.", "Check the rows marked as problems, then import."], notes: ["Possible duplicates are pointed out before you import."], see: ["import-tally"],
  },
  {
    id: "export", title: "Exporting data", area: "Data and settings", paths: ["/export", "/integrations"], anyOf: ["DATA_EXPORT"], words: "tally xml zoho quickbooks auditor download",
    about: "Files of your entries for an auditor or for other accounting software.",
    steps: ["Choose the software, the dates and what to include.", "Press **Validate & preview**, match any ledgers it asks about, then generate the file."], notes: ["To keep a copy of everything, make a backup instead."], see: ["backup"],
  },
  {
    id: "users", title: "Users and roles", area: "Data and settings", paths: ["/users"], anyOf: ["USERS_MANAGE"], words: "invite team permission accountant access disable remove",
    about: "Who can sign in to this business, and what each person can do.",
    steps: ["Press **Invite user**, choose a role, and send it. They choose their own password.", "Change a person's role, or add single permissions, from the list of members.", "Disable someone who left. Their past entries keep their name."],
    notes: ["To let employees see only their own payslips, use **Give a login** on Payroll, Employees."], tally: "Users and Passwords", see: ["employees"],
  },
  {
    id: "audit", title: "Audit log", area: "Data and settings", paths: ["/audit"], anyOf: ["AUDIT_VIEW"], words: "edit log history who changed",
    about: "Every change, who made it and when. It can't be edited or deleted by anyone.",
    steps: ["Filter by person, action or kind of record, and open a line to see what was there before and after."], tally: "Edit Log",
  },
  {
    id: "settings", title: "Workspace settings", area: "Data and settings", paths: ["/settings"], anyOf: ["SETTINGS_MANAGE"], words: "invoice details logo bank upi approval limit duplicate summary email",
    about: "How this business works: what prints on invoices, who has to approve, and which emails go out.",
    steps: ["**Invoice details**: address, logo, bank account, UPI and terms.", "**Accounting & workflow**: approval for every entry or from an amount, and a second approval from a higher one.", "**Transaction summary emails**: a daily or monthly summary to the admins."], see: ["period-lock", "backup", "approvals"],
  },
  {
    id: "period-lock", title: "Locking a finished period", area: "Data and settings", paths: [], href: "/settings", anyOf: ["SETTINGS_MANAGE"], words: "close month freeze books closed through reopen",
    about: "Once a month is checked or its GST is filed, close it so nobody changes it by mistake.",
    steps: ["In Workspace Settings, set **Closed through** to the last day that is finished, and give a reason.", "Entries on or before that day can no longer be made, altered or reversed."], notes: ["To correct something there, move the date back, with a reason. Every change of it is in the audit log."],
  },
  {
    id: "backup", title: "Backups", area: "Data and settings", paths: [], href: "/settings", anyOf: ["DATA_BACKUP"], words: "restore copy safe download automatic daily",
    about: "A full copy of this business, with files, payroll and history.",
    steps: ["In Workspace Settings, under **Backup**, download one now.", "Under **Automatic backups**, choose every day or every week and how many to keep."], notes: ["The file holds salaries and PAN numbers, so keep it somewhere safe.", "When the platform's Super Admin has set up a storage outside the database, each automatic backup is copied there too. The list of backups shows which ones are.", "The platform's Super Admin restores it, as a new workspace beside this one."], tally: "Data (Alt+Y), Backup and Restore",
  },
];

const BY_ID = new Map(HELP.map((t) => [t.id, t]));
export const helpTopic = (id: string) => BY_ID.get(id);

export type HelpReader = { permissions: ReadonlySet<string> | readonly string[]; employee: boolean };
export function mayRead(t: HelpTopic, who: HelpReader) {
  const has = (p: string) => (Array.isArray(who.permissions) ? who.permissions.includes(p) : (who.permissions as ReadonlySet<string>).has(p));
  return (!t.anyOf || t.anyOf.some(has)) && (!t.employee || who.employee);
}

/** The topic for an open page, by its path inside the workspace: the most exact one that fits. `*` stands for one part. */
export function topicFor(path: string, who?: HelpReader): HelpTopic | null {
  const parts = path.split(/[?#]/)[0].split("/").filter(Boolean);
  let best: HelpTopic | null = null, score = 0;
  for (const t of HELP) {
    if (who && !mayRead(t, who)) continue;
    for (const p of t.paths) {
      const want = p.split("/").filter(Boolean);
      if (want.length > parts.length || !want.every((w, i) => w === "*" || w === parts[i])) continue;
      // A named part counts for more than a wildcard, so /transactions/new isn't taken for a voucher.
      const s = want.reduce((n, w) => n + (w === "*" ? 1 : 1.5), 0);
      if (s > score) [best, score] = [t, s];
    }
  }
  return best;
}

const plain = (s: string) => s.toLowerCase().replace(/\*\*/g, "").replace(/[’']/g, "");
/** Topics with every word of the question in them, those with it in the title first. */
export function searchHelp(topics: HelpTopic[], query: string): HelpTopic[] {
  const words = plain(query).split(/[^\p{L}\p{N}.()-]+/u).filter((w) => w.length > 1 && !["how", "do", "to", "the", "an", "is", "in", "of", "my", "can", "what", "where", "for", "and"].includes(w));
  if (!words.length) return topics;
  const hits = topics.flatMap((t) => {
    const title = plain(t.title), key = plain(t.words ?? ""), rest = plain([t.about, ...(t.steps ?? []), ...(t.notes ?? []), t.tally ?? ""].join(" "));
    let s = 0;
    for (const w of words) {
      const n = title.includes(w) ? 5 : key.includes(w) ? 3 : rest.includes(w) ? 1 : 0;
      if (!n) return [];
      s += n;
    }
    return [{ t, s }];
  });
  return hits.sort((a, b) => b.s - a.s).map((h) => h.t);
}
