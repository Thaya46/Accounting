/** Which ledgers are sales and purchases. Pure, so reports and rules can share it. */
type TradingLedger = { type: string; code: string; group?: { name: string } | null };
/** Sales ledgers, as the Trading account and the sales register count them. */
export const isSalesLedger = (a: TradingLedger) => a.type === "INCOME" && (a.group?.name === "Sales Accounts" || a.code.includes("SALES"));
/** Purchase ledgers, as the Trading account and the purchase register count them. */
export const isPurchaseLedger = (a: TradingLedger) => a.type === "EXPENSE" && (a.group?.name === "Purchase Accounts" || a.code.includes("PURCH"));
