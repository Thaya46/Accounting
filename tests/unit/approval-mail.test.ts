import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
import { approvalMessage, newsFor } from "@/lib/accounting/approval-mail";

const at = (hhmm: string, day = "2026-12-24") => new Date(`${day}T${hhmm}:00Z`);
const base = { last: null as Date | null, now: at("10:00"), morning: false, waiting: [] as { at: Date }[], decided: [] as { at: Date; approved: boolean }[] };

describe("who hears about approvals, and when", () => {
  it("tells an approver as soon as something waits, once", () => {
    const first = { at: at("09:59") };
    expect(newsFor({ ...base, waiting: [first] })).toMatchObject({ waiting: [first] });
    // Told at 10:00 and it still waits: more entries don't bring more emails.
    expect(newsFor({ ...base, last: at("10:00"), now: at("11:30"), waiting: [first] })).toBeNull();
    expect(newsFor({ ...base, last: at("10:00"), now: at("11:30"), waiting: [first, { at: at("11:29") }] })).toBeNull();
  });

  it("tells them again once they have dealt with what they were told about", () => {
    const later = { at: at("11:29") };
    expect(newsFor({ ...base, last: at("10:00"), now: at("11:30"), waiting: [later] })).toMatchObject({ waiting: [later] });
    // However soon that is: otherwise nobody would tell them before the next morning.
    expect(newsFor({ ...base, last: at("11:28"), now: at("11:30"), waiting: [later] })).toMatchObject({ waiting: [later] });
  });

  it("reminds them each morning of everything that still waits", () => {
    const old = [{ at: at("09:00", "2026-12-20") }, { at: at("09:59") }];
    expect(newsFor({ ...base, last: at("10:00"), now: at("00:30", "2026-12-25"), morning: true, waiting: old })?.waiting).toHaveLength(2);
    expect(newsFor({ ...base, morning: true })).toBeNull();
  });

  it("tells whoever entered it about a rejection at once, and about approvals an hour apart", () => {
    const rejected = { at: at("09:59"), approved: false }, approved = { at: at("09:59"), approved: true };
    expect(newsFor({ ...base, last: at("09:58"), decided: [rejected] })).toMatchObject({ rejected: [rejected] });
    expect(newsFor({ ...base, last: at("09:58"), decided: [approved] })).toBeNull();
    expect(newsFor({ ...base, last: at("08:58"), decided: [approved, { at: at("08:00"), approved: true }] })?.approved).toEqual([approved]);
    // Held back, then passed on in the morning.
    expect(newsFor({ ...base, last: at("09:58"), now: at("00:30", "2026-12-25"), morning: true, decided: [approved] })?.approved).toEqual([approved]);
  });

  it("doesn't dig up old decisions for someone who was never written to", () => {
    expect(newsFor({ ...base, decided: [{ at: at("09:00", "2026-12-22"), approved: false }] })).toBeNull();
  });

  it("doesn't list again what an approver knows about when the email is about something else", () => {
    const n = newsFor({ ...base, last: at("09:58"), waiting: [{ at: at("09:00") }], decided: [{ at: at("09:59"), approved: false }] });
    expect([n?.rejected.length, n?.waiting.length]).toEqual([1, 0]);
  });
});

describe("the email", () => {
  const entry = (n: number, over = {}) => ({ at: at("09:59"), approved: true, ref: `TXN-000${n}`, what: `₹${n}00.00, Office rent`, path: `/transactions/t${n}`, toId: "u", by: "Kavya", reason: null, toPost: false, ...over });
  const waits = (n: number) => ({ at: at("09:59"), name: `TXN-010${n}`, line: `TXN-010${n}: ₹50.00, Tea, entered by Anand.`, byId: "x", firstById: null });

  it("gives the reason for a rejection and opens the entry", () => {
    const m = approvalMessage({ rejected: [entry(1, { approved: false, reason: "No bill attached" })], approved: [], waiting: [] });
    expect(m).toMatchObject({ subject: "TXN-0001 was rejected", path: "/transactions/t1", button: "Open the entry" });
    expect(m.lines).toEqual(['TXN-0001 (₹100.00, Office rent) was rejected by Kavya: "No bill attached"', "Correct it and send it for approval again."]);
  });

  it("puts everything for one person into one email, the most pressing first", () => {
    const m = approvalMessage({ rejected: [entry(1, { approved: false, reason: "Wrong date" }), entry(2, { approved: false, reason: "Twice" })], approved: [entry(3, { toPost: true })], waiting: [waits(1)] });
    expect(m).toMatchObject({ subject: "2 of your entries were rejected", path: "/transactions" });
    expect(m.lines.slice(2)).toEqual(["Correct them and send them for approval again.", "Waiting for your approval:", waits(1).line, "TXN-0003 (₹300.00, Office rent) was approved by Kavya. It still has to be posted."]);
  });

  it("says that a rejected supplier payment is made again, not corrected", () => {
    const pay = entry(9, { approved: false, reason: "Call them first", ref: "PR/26-27/0002", what: "₹14,932.00 to 2 suppliers", path: "/supplier-payments/p9", payment: true });
    const again = "The bills of a rejected supplier payment are due again, so you can make a new payment for them.";
    expect(approvalMessage({ rejected: [pay], approved: [], waiting: [] })).toEqual({
      subject: "PR/26-27/0002 was rejected", button: "Open the payment", path: "/supplier-payments/p9", lines: ['PR/26-27/0002 (₹14,932.00 to 2 suppliers) was rejected by Kavya: "Call them first"', again],
    });
    expect(approvalMessage({ rejected: [entry(1, { approved: false }), pay], approved: [], waiting: [] }).lines.slice(2)).toEqual(["Correct the entries and send them for approval again.", again]);
  });

  it("lists at most eight entries", () => {
    const m = approvalMessage({ rejected: [], approved: [], waiting: Array.from({ length: 12 }, (_, i) => waits(i)) });
    expect([m.subject, m.path, m.lines.length, m.lines.at(-1)]).toEqual(["12 entries are waiting for your approval", "/approvals", 10, "And 4 more."]);
    expect(approvalMessage({ rejected: [], approved: [], waiting: [waits(1)] }).subject).toBe("TXN-0101 is waiting for your approval");
  });
});
