import { env } from "@/lib/env";

type Rendered = { subject: string; html: string; text: string };

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function layout(title: string, bodyHtml: string, cta?: { label: string; url: string }) {
  const button = cta
    ? `<p style="margin:28px 0"><a href="${esc(cta.url)}" style="background:#1d55e5;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">${esc(cta.label)}</a></p>
       <p style="color:#64748b;font-size:12px">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${esc(cta.url)}</span></p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#f2f6fb;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #e2e8f0;border-radius:12px">
  <tr><td style="padding:24px 28px;border-bottom:1px solid #e2e8f0"><strong style="font-size:16px;color:#1d55e5">BIZACC</strong></td></tr>
  <tr><td style="padding:28px">
    <h1 style="font-size:20px;margin:0 0 16px">${esc(title)}</h1>
    ${bodyHtml}
    ${button}
  </td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:12px">
    This is an automated security email from BIZACC. We never send passwords by email.
  </td></tr></table></td></tr></table></body></html>`;
}

const p = (s: string) => `<p style="line-height:1.6;margin:0 0 12px">${s}</p>`;

export function invitationEmail(opts: {
  name: string;
  workspaceName: string;
  roleName: string;
  invitedBy: string;
  token: string;
  expiresHours: number;
  isAdmin: boolean;
}): Rendered {
  const url = `${env.appUrl}/invite/${opts.token}`;
  const subject = opts.isAdmin
    ? `You're invited to administer ${opts.workspaceName} on BIZACC`
    : `You're invited to join ${opts.workspaceName} on BIZACC`;
  const html = layout(
    subject,
    p(`Hi ${esc(opts.name)},`) +
      p(`${esc(opts.invitedBy)} invited you to <strong>${esc(opts.workspaceName)}</strong> as <strong>${esc(opts.roleName)}</strong>.`) +
      p(`Use the secure link below to verify your email and choose your password. ${opts.isAdmin ? "As an administrator you will also set up an authenticator app (MFA)." : ""}`) +
      p(`This link expires in ${opts.expiresHours} hours and can be used once.`),
    { label: "Accept invitation", url },
  );
  const text = `Hi ${opts.name},\n\n${opts.invitedBy} invited you to ${opts.workspaceName} as ${opts.roleName}.\nAccept the invitation and set your password (link valid for ${opts.expiresHours} hours, single use):\n${url}\n`;
  return { subject, html, text };
}

export function passwordResetEmail(opts: { name: string; token: string; expiresMinutes: number }): Rendered {
  const url = `${env.appUrl}/reset-password/${opts.token}`;
  const subject = "Reset your BIZACC password";
  const html = layout(
    subject,
    p(`Hi ${esc(opts.name)},`) +
      p("We received a request to reset your password. If this was you, use the link below.") +
      p(`The link expires in ${opts.expiresMinutes} minutes. If you did not ask for this, you can ignore this email — your password will not change.`),
    { label: "Reset password", url },
  );
  return { subject, html, text: `Reset your password (valid ${opts.expiresMinutes} minutes):\n${url}\n\nIf you did not request this, ignore this email.` };
}

export function accountActivatedEmail(opts: { name: string; workspaceName?: string }): Rendered {
  const subject = "Your BIZACC account is active";
  const where = opts.workspaceName ? ` for ${esc(opts.workspaceName)}` : "";
  const html = layout(subject, p(`Hi ${esc(opts.name)},`) + p(`Your email is verified and your account${where} is now active.`), {
    label: "Sign in",
    url: `${env.appUrl}/login`,
  });
  return { subject, html, text: `Hi ${opts.name}, your email is verified and your account${opts.workspaceName ? ` for ${opts.workspaceName}` : ""} is active. Sign in: ${env.appUrl}/login` };
}

export function mfaNotificationEmail(opts: { name: string; event: "enabled" | "disabled" | "recovery_used" | "recovery_regenerated" }): Rendered {
  const messages = {
    enabled: "Multi-factor authentication was turned on for your account.",
    disabled: "Multi-factor authentication was turned off for your account.",
    recovery_used: "A backup recovery code was just used to sign in to your account.",
    recovery_regenerated: "New backup recovery codes were generated. Previous codes no longer work.",
  } as const;
  const subject = "Security update for your BIZACC account";
  const html = layout(subject, p(`Hi ${esc(opts.name)},`) + p(messages[opts.event]) + p("If this wasn't you, reset your password immediately and contact your administrator."));
  return { subject, html, text: `${messages[opts.event]} If this wasn't you, reset your password immediately.` };
}

export function suspiciousLoginEmail(opts: { name: string; ip: string; userAgent: string; when: string }): Rendered {
  const subject = "New sign-in to your BIZACC account";
  const html = layout(
    subject,
    p(`Hi ${esc(opts.name)},`) +
      p("We noticed a sign-in from a new location or device:") +
      `<ul style="color:#334155;line-height:1.7"><li>Time: ${esc(opts.when)}</li><li>IP address: ${esc(opts.ip)}</li><li>Device: ${esc(opts.userAgent.slice(0, 120))}</li></ul>` +
      p("If this was you, no action is needed. Otherwise reset your password and review your active sessions."),
  );
  return { subject, html, text: `New sign-in at ${opts.when} from ${opts.ip} (${opts.userAgent.slice(0, 120)}). If this wasn't you, reset your password.` };
}

export function transactionSummaryEmail(opts: {
  name: string;
  workspaceName: string;
  period: string;
  /** Concrete period, e.g. "15 Oct 2026" or "October 2026". */
  rangeLabel?: string;
  income: string;
  expenses: string;
  net: string;
  count: number;
}): Rendered {
  const when = opts.rangeLabel ? ` — ${opts.rangeLabel}` : "";
  const subject = `${opts.workspaceName}: ${opts.period} transaction summary${when}`;
  const html = layout(
    subject,
    p(`Hi ${esc(opts.name)}, here is the ${esc(opts.period.toLowerCase())} summary for ${esc(opts.workspaceName)}${opts.rangeLabel ? ` covering <strong>${esc(opts.rangeLabel)}</strong>` : ""}.`) +
      `<table style="width:100%;border-collapse:collapse;margin:8px 0 16px">
        <tr><td style="padding:6px 0;color:#64748b">Transactions posted</td><td align="right">${opts.count}</td></tr>
        <tr><td style="padding:6px 0;color:#64748b">Income</td><td align="right" style="color:#0b7d55">${esc(opts.income)}</td></tr>
        <tr><td style="padding:6px 0;color:#64748b">Expenses</td><td align="right" style="color:#c81a40">${esc(opts.expenses)}</td></tr>
        <tr><td style="padding:6px 0;font-weight:600">Net</td><td align="right" style="font-weight:600">${esc(opts.net)}</td></tr></table>`,
    { label: "Open dashboard", url: `${env.appUrl}/login` },
  );
  return { subject, html, text: `${opts.period} summary for ${opts.workspaceName}${when}: ${opts.count} posted, income ${opts.income}, expenses ${opts.expenses}, net ${opts.net}.` };
}

/** A business's own email to its customer: its name at the top, no platform security footer. */
/** An employee's payslip: which month, and a link that asks for their PAN or date of birth. No amounts, since anyone may see the inbox. */
export function payslipEmail(opts: { company: string; employee: string; month: string; lock: "PAN" | "DOB"; url: string; days: number; canReply: boolean }): Rendered {
  const asks = opts.lock === "PAN" ? "your PAN" : "your date of birth";
  const html = businessLayout(
    opts.company,
    `Your payslip for ${opts.month}`,
    p(`Dear ${esc(opts.employee)},`) +
      p(`Your payslip for <strong>${esc(opts.month)}</strong> is ready. The link asks for ${asks}, so only you can open it.`) +
      `<p style="margin:24px 0"><a href="${esc(opts.url)}" style="background:#1d55e5;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">Open your payslip</a></p>` +
      `<p style="color:#64748b;font-size:12px;margin:0 0 18px">The link works for ${opts.days} days. If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${esc(opts.url)}</span></p>` +
      p(esc(opts.company)),
    `Sent by ${esc(opts.company)} using BIZACC.${opts.canReply ? ` Reply to this email to reach ${esc(opts.company)}.` : ""}`,
  );
  const text = [`Dear ${opts.employee},`, "", `Your payslip for ${opts.month} is ready. The link asks for ${asks}, so only you can open it.`, "", `Open your payslip (link works for ${opts.days} days):`, opts.url, "", opts.company].join("\n");
  return { subject: `Payslip for ${opts.month} - ${opts.company}`, html, text };
}

/** Tells the Super Admin that something on the site failed. The facts are already cleaned of names and numbers. */
export function problemEmail(opts: { what: string; why: string; facts: [string, string][]; url: string }): Rendered {
  const rows = opts.facts.map(([k, v]) => `<tr><td style="padding:8px 12px 8px 0;color:#64748b;font-size:13px;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:8px 0;font-size:13px;word-break:break-word">${esc(v)}</td></tr>`).join("");
  const html = businessLayout(
    "BIZACC",
    opts.what,
    p(esc(opts.why)) +
      (rows ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;border-top:1px solid #e2e8f0">${rows}</table>` : "") +
      `<p style="margin:24px 0"><a href="${esc(opts.url)}" style="background:#1d55e5;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">Open Problems</a></p>`,
    "Sent to the people who look after BIZACC. Change who gets these alerts, or turn them off, in Platform Settings.",
  );
  return { subject: `BIZACC: ${opts.what}`, html, text: [opts.what, "", opts.why, "", ...opts.facts.map(([k, v]) => `${k}: ${v}`), "", `Open Problems: ${opts.url}`].join("\n") };
}

/** A short message between an employee and the office: a request that waits, or what was decided. */
export function staffEmail(opts: { company: string; name: string; subject: string; lines: string[]; button: string; url: string }): Rendered {
  const html = businessLayout(
    opts.company,
    opts.subject,
    p(`Hi ${esc(opts.name)},`) +
      opts.lines.map((l) => p(esc(l))).join("") +
      `<p style="margin:24px 0"><a href="${esc(opts.url)}" style="background:#1d55e5;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">${esc(opts.button)}</a></p>`,
    `Sent by ${esc(opts.company)} using BIZACC.`,
  );
  return { subject: opts.subject, html, text: [`Hi ${opts.name},`, "", ...opts.lines, "", `${opts.button}: ${opts.url}`, "", opts.company].join("\n") };
}

function businessLayout(company: string, title: string, bodyHtml: string, footer: string) {
  return `<!doctype html><html><body style="margin:0;background:#f2f6fb;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
  <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border:1px solid #e2e8f0;border-radius:12px">
  <tr><td style="padding:22px 28px;border-bottom:1px solid #e2e8f0"><strong style="font-size:16px">${esc(company)}</strong></td></tr>
  <tr><td style="padding:28px">
    <h1 style="font-size:19px;margin:0 0 16px">${esc(title)}</h1>
    ${bodyHtml}
  </td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:12px">${footer}</td></tr></table></td></tr></table></body></html>`;
}

export function paymentReminderEmail(opts: {
  company: string;
  party: string;
  bills: { refNo: string; date: string; dueDate: string; days: number; pending: string }[];
  total: string;
  note?: string;
  bank?: { name?: string | null; account?: string | null; ifsc?: string | null; upi?: string | null };
  contact?: { email?: string | null; phone?: string | null };
  canReply: boolean;
}): Rendered {
  const subject = `Payment reminder from ${opts.company}: ${opts.total} overdue`;
  const cell = "padding:8px 6px;border-bottom:1px solid #e2e8f0;font-size:13px";
  const rows = opts.bills
    .map((b) => `<tr><td style="${cell}">${esc(b.refNo)}</td><td style="${cell}">${esc(b.date)}</td><td style="${cell}">${esc(b.dueDate)}</td><td style="${cell}" align="right">${b.days}</td><td style="${cell}" align="right">${esc(b.pending)}</td></tr>`)
    .join("");
  const head = (s: string, right = false) => `<th style="padding:8px 6px;border-bottom:2px solid #cbd5e1;font-size:12px;color:#64748b;text-align:${right ? "right" : "left"}">${s}</th>`;
  const bank = opts.bank && (opts.bank.account || opts.bank.upi)
    ? p(
        `<strong>How to pay</strong><br>` +
          [opts.bank.name ? `Bank: ${esc(opts.bank.name)}` : "", opts.bank.account ? `Account: ${esc(opts.bank.account)}` : "", opts.bank.ifsc ? `IFSC: ${esc(opts.bank.ifsc)}` : "", opts.bank.upi ? `UPI: ${esc(opts.bank.upi)}` : ""].filter(Boolean).join("<br>"),
      )
    : "";
  const contactRaw = [opts.contact?.phone ?? "", opts.contact?.email ?? ""].filter(Boolean);
  const contact = contactRaw.map(esc).join(" · ");
  const html = businessLayout(
    opts.company,
    "Payment reminder",
    p(`Dear ${esc(opts.party)},`) +
      p(`Our records show the following ${opts.bills.length === 1 ? "invoice is" : "invoices are"} past due, <strong>${esc(opts.total)}</strong> in all. If you have already paid, please ignore this reminder or let us know the payment details.`) +
      (opts.note ? p(esc(opts.note).replace(/\n/g, "<br>")) : "") +
      `<table style="width:100%;border-collapse:collapse;margin:4px 0 18px"><tr>${head("Invoice")}${head("Date")}${head("Due")}${head("Days late", true)}${head("Amount due", true)}</tr>${rows}
        <tr><td colspan="4" style="padding:10px 6px;font-weight:600">Total overdue</td><td align="right" style="padding:10px 6px;font-weight:600">${esc(opts.total)}</td></tr></table>` +
      bank +
      p(`Thank you,<br>${esc(opts.company)}${contact ? `<br><span style="color:#64748b">${contact}</span>` : ""}`),
    `Sent by ${esc(opts.company)} using BIZACC.${opts.canReply ? ` Reply to this email to reach ${esc(opts.company)}.` : ""}`,
  );
  const text = [
    `Dear ${opts.party},`,
    "",
    `The following invoices are past due, ${opts.total} in all. If you have already paid, please ignore this reminder or let us know the payment details.`,
    ...(opts.note ? ["", opts.note] : []),
    "",
    ...opts.bills.map((b) => `${b.refNo}  dated ${b.date}, due ${b.dueDate} (${b.days} days late): ${b.pending}`),
    `Total overdue: ${opts.total}`,
    ...(opts.bank && (opts.bank.account || opts.bank.upi) ? ["", "How to pay:", opts.bank.name ? `Bank: ${opts.bank.name}` : "", opts.bank.account ? `Account: ${opts.bank.account}` : "", opts.bank.ifsc ? `IFSC: ${opts.bank.ifsc}` : "", opts.bank.upi ? `UPI: ${opts.bank.upi}` : ""].filter(Boolean) : []),
    "",
    `Thank you,`,
    opts.company,
    ...(contactRaw.length ? [contactRaw.join(" | ")] : []),
  ].join("\n");
  return { subject, html, text };
}

/** An invoice, note, receipt or payment advice sent to the customer or supplier, with a link to view and print it. */
export function documentEmail(opts: {
  company: string;
  party: string;
  /** "Invoice", "Credit note", "Receipt", "Payment advice"... */
  label: string;
  number: string;
  date: string;
  amount: string;
  dueDate?: string | null;
  kind: "SALES" | "CREDIT_NOTE" | "DEBIT_NOTE" | "RECEIPT" | "PAYMENT" | "QUOTATION" | "SALES_ORDER" | "PURCHASE_ORDER" | "DELIVERY_NOTE";
  url: string;
  days: number;
  note?: string;
  bank?: { name?: string | null; account?: string | null; ifsc?: string | null; upi?: string | null };
  contact?: { email?: string | null; phone?: string | null };
  canReply: boolean;
}): Rendered {
  const lead = {
    SALES: `Please find our invoice <strong>${esc(opts.number)}</strong> dated ${esc(opts.date)} for <strong>${esc(opts.amount)}</strong>${opts.dueDate ? `, due on ${esc(opts.dueDate)}` : ""}.`,
    CREDIT_NOTE: `We have issued credit note <strong>${esc(opts.number)}</strong> dated ${esc(opts.date)} for <strong>${esc(opts.amount)}</strong>, which reduces what you owe us.`,
    DEBIT_NOTE: `We have issued debit note <strong>${esc(opts.number)}</strong> dated ${esc(opts.date)} for <strong>${esc(opts.amount)}</strong>, which reduces what we owe you.`,
    RECEIPT: `Thank you. We have received <strong>${esc(opts.amount)}</strong> on ${esc(opts.date)}. Your receipt number is <strong>${esc(opts.number)}</strong>.`,
    PAYMENT: `We have paid you <strong>${esc(opts.amount)}</strong> on ${esc(opts.date)} (our voucher ${esc(opts.number)}). The details are in the payment advice.`,
    QUOTATION: `Please find our quotation <strong>${esc(opts.number)}</strong> dated ${esc(opts.date)} for <strong>${esc(opts.amount)}</strong>.${opts.dueDate ? ` It is valid until ${esc(opts.dueDate)}.` : ""}`,
    SALES_ORDER: `We have recorded your order. Our sales order <strong>${esc(opts.number)}</strong> dated ${esc(opts.date)} is for <strong>${esc(opts.amount)}</strong>${opts.dueDate ? `, to be delivered by ${esc(opts.dueDate)}` : ""}. Please tell us if anything needs to change.`,
    PURCHASE_ORDER: `Please find our purchase order <strong>${esc(opts.number)}</strong> dated ${esc(opts.date)} for <strong>${esc(opts.amount)}</strong>.${opts.dueDate ? ` We expect it by ${esc(opts.dueDate)}.` : ""} Please confirm that you can supply it.`,
    DELIVERY_NOTE: `Please find our delivery note <strong>${esc(opts.number)}</strong> dated ${esc(opts.date)} for goods worth <strong>${esc(opts.amount)}</strong>.`,
  }[opts.kind];
  const plainLead = lead.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const subject =
    opts.kind === "RECEIPT" ? `Receipt for your payment of ${opts.amount} - ${opts.company}`
    : opts.kind === "PAYMENT" ? `Payment advice from ${opts.company}: ${opts.amount}`
    : `${opts.label} ${opts.number} from ${opts.company}`;
  const pay = opts.kind === "SALES" && opts.bank && (opts.bank.account || opts.bank.upi);
  const contactRaw = [opts.contact?.phone ?? "", opts.contact?.email ?? ""].filter(Boolean);
  const html = businessLayout(
    opts.company,
    `${opts.label} ${opts.number}`,
    p(`Dear ${esc(opts.party)},`) +
      p(lead) +
      (opts.note ? p(esc(opts.note).replace(/\n/g, "<br>")) : "") +
      `<p style="margin:24px 0"><a href="${esc(opts.url)}" style="background:#1d55e5;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">View and print the ${esc(opts.label.toLowerCase())}</a></p>` +
      `<p style="color:#64748b;font-size:12px;margin:0 0 18px">The link works for ${opts.days} days. If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${esc(opts.url)}</span></p>` +
      (pay
        ? p(`<strong>How to pay</strong><br>` + [opts.bank!.name ? `Bank: ${esc(opts.bank!.name)}` : "", opts.bank!.account ? `Account: ${esc(opts.bank!.account)}` : "", opts.bank!.ifsc ? `IFSC: ${esc(opts.bank!.ifsc)}` : "", opts.bank!.upi ? `UPI: ${esc(opts.bank!.upi)}` : ""].filter(Boolean).join("<br>"))
        : "") +
      p(`Thank you,<br>${esc(opts.company)}${contactRaw.length ? `<br><span style="color:#64748b">${contactRaw.map(esc).join(" · ")}</span>` : ""}`),
    `Sent by ${esc(opts.company)} using BIZACC.${opts.canReply ? ` Reply to this email to reach ${esc(opts.company)}.` : ""}`,
  );
  const text = [
    `Dear ${opts.party},`,
    "",
    plainLead,
    ...(opts.note ? ["", opts.note] : []),
    "",
    `View and print the ${opts.label.toLowerCase()} (link works for ${opts.days} days):`,
    opts.url,
    ...(pay ? ["", "How to pay:", opts.bank!.name ? `Bank: ${opts.bank!.name}` : "", opts.bank!.account ? `Account: ${opts.bank!.account}` : "", opts.bank!.ifsc ? `IFSC: ${opts.bank!.ifsc}` : "", opts.bank!.upi ? `UPI: ${opts.bank!.upi}` : ""].filter(Boolean) : []),
    "",
    "Thank you,",
    opts.company,
    ...(contactRaw.length ? [contactRaw.join(" | ")] : []),
  ].join("\n");
  return { subject, html, text };
}
