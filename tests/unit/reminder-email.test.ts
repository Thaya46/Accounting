import { describe, expect, it } from "vitest";
import { paymentReminderEmail } from "@/lib/email/templates";

const base = {
  company: "ABC & Sons",
  party: "Bengaluru <Retail>",
  bills: [
    { refNo: "ABC/26-27/0001", date: "17 Dec 2026", dueDate: "17 Dec 2026", days: 4, pending: "₹84,614.00" },
    { refNo: "ABC/26-27/0002", date: "18 Dec 2026", dueDate: "19 Dec 2026", days: 2, pending: "₹1,000.00" },
  ],
  total: "₹85,614.00",
  canReply: true,
};

describe("payment reminder email", () => {
  it("lists every overdue bill with the total, from the business", () => {
    const m = paymentReminderEmail({ ...base, note: "Please pay by Friday.\nThanks", bank: { name: "HDFC Bank", account: "50100012345678", ifsc: "HDFC0001234", upi: null }, contact: { phone: "+91 44 4000 1234", email: "accounts@abc.test" } });
    expect(m.subject).toBe("Payment reminder from ABC & Sons: ₹85,614.00 overdue");
    expect(m.text).toContain("ABC/26-27/0001  dated 17 Dec 2026, due 17 Dec 2026 (4 days late): ₹84,614.00");
    expect(m.text).toContain("Total overdue: ₹85,614.00");
    expect(m.text).toContain("Account: 50100012345678");
    expect(m.text).toContain("+91 44 4000 1234 | accounts@abc.test");
    expect(m.html).toContain("Please pay by Friday.<br>Thanks");
    expect(m.html).toContain("Reply to this email to reach ABC &amp; Sons.");
    expect(m.html).not.toContain("security email");
  });

  it("escapes names in the HTML and leaves out what isn't given", () => {
    const m = paymentReminderEmail({ ...base, canReply: false });
    expect(m.html).toContain("Dear Bengaluru &lt;Retail&gt;,");
    expect(m.html).not.toContain("<Retail>");
    expect(m.html).not.toContain("How to pay");
    expect(m.html).not.toContain("Reply to this email");
    expect(m.text).not.toContain("How to pay");
  });
});
