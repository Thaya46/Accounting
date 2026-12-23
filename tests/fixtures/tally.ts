/** Made-up books in the shape of TallyPrime's XML exports: "Rao & Sons", with a few ledgers, one item and a month's vouchers. */

const T = "\u0026#4; "; // Tally puts this marker before its own standard names.
const msg = (body: string) => `<TALLYMESSAGE xmlns:UDF="TallyUDF">${body}</TALLYMESSAGE>`;
const envelope = (report: string, body: string) =>
  `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>${report}</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>Rao &amp; Sons</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>\r\n${body}\r\n</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
const name = (n: string, alias = "") => `<LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>${n}</NAME>${alias ? `<NAME>${alias}</NAME>` : ""}</NAME.LIST><LANGUAGEID> 1033</LANGUAGEID></LANGUAGENAME.LIST>`;
const ledger = (n: string, parent: string, more = "") => msg(`<LEDGER NAME="${n}" RESERVEDNAME=""><PARENT>${parent}</PARENT>${more}${name(n)}</LEDGER>`);
const openingBill = (ref: string, date: string, amount: string) => `<BILLALLOCATIONS.LIST><BILLDATE>${date}</BILLDATE><NAME>${ref}</NAME><BILLCREDITPERIOD>30 Days</BILLCREDITPERIOD><OPENINGBALANCE>${amount}</OPENINGBALANCE></BILLALLOCATIONS.LIST>`;

export const TALLY_MASTERS = envelope("All Masters", [
  msg(`<GROUP NAME="Sundry Debtors" RESERVEDNAME="Sundry Debtors"><PARENT>Current Assets</PARENT><ISREVENUE>No</ISREVENUE><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE></GROUP>`),
  msg(`<GROUP NAME="Chennai Customers" RESERVEDNAME=""><PARENT>Sundry Debtors</PARENT><ISREVENUE>No</ISREVENUE><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE></GROUP>`),
  ledger("Profit &amp; Loss A/c", `${T}Primary`, "<OPENINGBALANCE>20000.00</OPENINGBALANCE>"),
  ledger("Cash", "Cash-in-Hand", "<OPENINGBALANCE>-8000.00</OPENINGBALANCE>"),
  ledger("HDFC Bank", "Bank Accounts", "<OPENINGBALANCE>-50000.00</OPENINGBALANCE>"),
  ledger("Capital", "Capital Account", "<OPENINGBALANCE>50000.00</OPENINGBALANCE>"),
  ledger("Asha &amp; Co", "Chennai Customers", `<LEDSTATENAME>Tamil Nadu</LEDSTATENAME><PARTYGSTIN>33AAPFU0939F1Z2</PARTYGSTIN><EMAIL>not an email</EMAIL><BILLCREDITPERIOD>30 Days</BILLCREDITPERIOD><OPENINGBALANCE>-15000.00</OPENINGBALANCE>${openingBill("OLD-1", "20260210", "-10000.00")}${openingBill("OLD-2", "20260320", "-5000.00")}`),
  ledger("Bharat Traders", "Sundry Creditors", `<LEDSTATENAME>Tamil Nadu</LEDSTATENAME><OPENINGBALANCE>8000.00</OPENINGBALANCE>${openingBill("BT-77", "20260301", "8000.00")}`),
  ledger("Sales", "Sales Accounts"),
  ledger("Purchases", "Purchase Accounts"),
  ledger("Freight", "Indirect Expenses"),
  ledger("Output CGST 9%", "Duties &amp; Taxes", "<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>CGST</GSTDUTYHEAD>"),
  ledger("Output SGST 9%", "Duties &amp; Taxes", "<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>SGST/UTGST</GSTDUTYHEAD>"),
  msg(`<UNIT NAME="Nos" RESERVEDNAME=""><NAME>Nos</NAME><ISSIMPLEUNIT>Yes</ISSIMPLEUNIT></UNIT>`),
  msg(`<GODOWN NAME="Main Location" RESERVEDNAME="Main Location"><PARENT/></GODOWN>`),
  msg(`<GODOWN NAME="Shop" RESERVEDNAME=""><PARENT/></GODOWN>`),
  msg(`<STOCKITEM NAME="Steel Bolt" RESERVEDNAME=""><PARENT/><BASEUNITS>Nos</BASEUNITS><OPENINGBALANCE> 100 Nos</OPENINGBALANCE><OPENINGVALUE>-5000.00</OPENINGVALUE><OPENINGRATE>50.00/Nos</OPENINGRATE><GSTDETAILS.LIST><APPLICABLEFROM>20250401</APPLICABLEFROM><HSNCODE>7318</HSNCODE><STATEWISEDETAILS.LIST><STATENAME>${T}Any</STATENAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD><GSTRATE> 9</GSTRATE></RATEDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>SGST/UTGST</GSTRATEDUTYHEAD><GSTRATE> 9</GSTRATE></RATEDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATE> 18</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST><BATCHALLOCATIONS.LIST><GODOWNNAME>Main Location</GODOWNNAME><OPENINGBALANCE> 100 Nos</OPENINGBALANCE><OPENINGVALUE>-5000.00</OPENINGVALUE></BATCHALLOCATIONS.LIST>${name("Steel Bolt", "SB-1")}</STOCKITEM>`),
  msg(`<VOUCHERTYPE NAME="GST Sales" RESERVEDNAME=""><PARENT>Sales</PARENT></VOUCHERTYPE>`),
].join("\r\n"));

const bill = (type: string, ref: string, amount: string, credit = "") => `<BILLALLOCATIONS.LIST><NAME>${ref}</NAME>${credit ? `<BILLCREDITPERIOD>${credit}</BILLCREDITPERIOD>` : ""}<BILLTYPE>${type}</BILLTYPE><AMOUNT>${amount}</AMOUNT></BILLALLOCATIONS.LIST>`;
const entry = (tag: string, ledgerName: string, amount: string, more = "") => `<${tag}.LIST><LEDGERNAME>${ledgerName}</LEDGERNAME><ISDEEMEDPOSITIVE>${amount.startsWith("-") ? "Yes" : "No"}</ISDEEMEDPOSITIVE><AMOUNT>${amount}</AMOUNT>${more}</${tag}.LIST>`;
const voucher = (n: number, type: string, number: string, date: string, body: string) =>
  msg(`<VOUCHER REMOTEID="rao-${n}" VCHTYPE="${type}" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>${date}</DATE><GUID>rao-guid-${n}</GUID><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${number}</VOUCHERNUMBER>${body}</VOUCHER>`);
const goods = (qty: string, rate: string, amount: string, ledgerName: string, deemed: "Yes" | "No") =>
  `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Steel Bolt</STOCKITEMNAME><ISDEEMEDPOSITIVE>${deemed}</ISDEEMEDPOSITIVE><RATE>${rate}/Nos</RATE><AMOUNT>${amount}</AMOUNT><ACTUALQTY> ${qty} Nos</ACTUALQTY><BILLEDQTY> ${qty} Nos</BILLEDQTY><BATCHALLOCATIONS.LIST><GODOWNNAME>Main Location</GODOWNNAME><AMOUNT>${amount}</AMOUNT><ACTUALQTY> ${qty} Nos</ACTUALQTY></BATCHALLOCATIONS.LIST>${entry("ACCOUNTINGALLOCATIONS", ledgerName, amount)}</ALLINVENTORYENTRIES.LIST>`;
const gst = (amount: string) => entry("LEDGERENTRIES", "Output CGST 9%", amount) + entry("LEDGERENTRIES", "Output SGST 9%", amount);
const moved = (tag: string, godown: string, amount: string) => `<${tag}.LIST><STOCKITEMNAME>Steel Bolt</STOCKITEMNAME><RATE>50.00/Nos</RATE><AMOUNT>${amount}</AMOUNT><ACTUALQTY> 20 Nos</ACTUALQTY><BILLEDQTY> 20 Nos</BILLEDQTY><BATCHALLOCATIONS.LIST><GODOWNNAME>${godown}</GODOWNNAME><AMOUNT>${amount}</AMOUNT><ACTUALQTY> 20 Nos</ACTUALQTY></BATCHALLOCATIONS.LIST></${tag}.LIST>`;

export const TALLY_VOUCHERS = envelope("DayBook", [
  // A credit sale of 10 bolts, with GST.
  voucher(1, "GST Sales", "S/1", "20260405", `<PARTYLEDGERNAME>Asha &amp; Co</PARTYLEDGERNAME><PLACEOFSUPPLY>Tamil Nadu</PLACEOFSUPPLY><ISINVOICE>Yes</ISINVOICE><NARRATION>Bolts for site &lt;A&gt;</NARRATION>${goods("10", "100.00", "1000.00", "Sales", "No")}${entry("LEDGERENTRIES", "Asha &amp; Co", "-1180.00", bill("New Ref", "S/1", "-1180.00", "30 Days"))}${gst("90.00")}`),
  // A purchase of 40 bolts without GST, on the supplier's bill number.
  voucher(2, "Purchase", "P/1", "20260406", `<PARTYLEDGERNAME>Bharat Traders</PARTYLEDGERNAME><REFERENCE>BT-101</REFERENCE><REFERENCEDATE>20260404</REFERENCEDATE>${goods("40", "55.00", "-2200.00", "Purchases", "Yes")}${entry("LEDGERENTRIES", "Bharat Traders", "2200.00", bill("New Ref", "BT-101", "2200.00"))}`),
  // One cheque against an opening bill and this month's invoice, cleared by the bank.
  voucher(3, "Receipt", "R/1", "20260412", `${entry("ALLLEDGERENTRIES", "Asha &amp; Co", "11180.00", bill("Agst Ref", "OLD-1", "10000.00") + bill("Agst Ref", "S/1", "1180.00"))}${entry("ALLLEDGERENTRIES", "HDFC Bank", "-11180.00", `<BANKALLOCATIONS.LIST><DATE>20260412</DATE><INSTRUMENTDATE>20260411</INSTRUMENTDATE><BANKERSDATE>20260415</BANKERSDATE><TRANSACTIONTYPE>Cheque/DD</TRANSACTIONTYPE><INSTRUMENTNUMBER>000123</INSTRUMENTNUMBER><AMOUNT>-11180.00</AMOUNT></BANKALLOCATIONS.LIST>`)}`),
  // Money received in advance, used up by the next invoice.
  voucher(4, "Receipt", "R/2", "20260413", `${entry("ALLLEDGERENTRIES", "Asha &amp; Co", "500.00", bill("Advance", "ADV-1", "500.00"))}${entry("ALLLEDGERENTRIES", "Cash", "-500.00")}`),
  voucher(5, "GST Sales", "S/2", "20260414", `<PARTYLEDGERNAME>Asha &amp; Co</PARTYLEDGERNAME><PLACEOFSUPPLY>Tamil Nadu</PLACEOFSUPPLY>${goods("5", "100.00", "500.00", "Sales", "No")}${entry("LEDGERENTRIES", "Asha &amp; Co", "-590.00", bill("Agst Ref", "ADV-1", "-500.00") + bill("New Ref", "S/2", "-90.00", "30 Days"))}${gst("45.00")}`),
  // Two bolts of the first sale come back.
  voucher(6, "Credit Note", "CN/1", "20260416", `<PARTYLEDGERNAME>Asha &amp; Co</PARTYLEDGERNAME>${goods("2", "100.00", "-200.00", "Sales", "Yes")}${entry("LEDGERENTRIES", "Asha &amp; Co", "236.00", bill("Agst Ref", "OLD-2", "236.00"))}${gst("-18.00")}`),
  // Paying the supplier's opening bill, and freight.
  voucher(7, "Payment", "PY/1", "20260417", `${entry("ALLLEDGERENTRIES", "Bharat Traders", "-3000.00", bill("Agst Ref", "BT-77", "-3000.00"))}${entry("ALLLEDGERENTRIES", "HDFC Bank", "3000.00")}`),
  voucher(8, "Journal", "J/1", "20260418", `<NARRATION>Freight in dollars</NARRATION>${entry("ALLLEDGERENTRIES", "Freight", "-$10.00 @ ₹ 82.50/$ = -₹ 825.00")}${entry("ALLLEDGERENTRIES", "Cash", "825.00")}`),
  // Twenty bolts moved to the shop.
  voucher(9, "Stock Journal", "SJ/1", "20260420", `${moved("INVENTORYENTRIESOUT", "Main Location", "1000.00")}${moved("INVENTORYENTRIESIN", "Shop", "-1000.00")}`),
  voucher(10, "Receipt", "R/3", "20260421", `<ISCANCELLED>Yes</ISCANCELLED>`),
  voucher(11, "Journal", "J/2", "20260421", `<ISOPTIONAL>Yes</ISOPTIONAL>${entry("ALLLEDGERENTRIES", "Freight", "-10.00")}${entry("ALLLEDGERENTRIES", "Cash", "10.00")}`),
  voucher(12, "Sales Order", "SO/1", "20260421", `<PARTYLEDGERNAME>Asha &amp; Co</PARTYLEDGERNAME>`),
].join("\r\n"));
