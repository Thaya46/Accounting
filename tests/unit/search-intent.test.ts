import { describe, expect, it } from "vitest";
import { didYouMean, searchIntent, stem } from "@/lib/search/intent";

const TODAY = "2026-12-28"; // a Monday
const ask = (q: string, today = TODAY) => searchIntent(q, today, 4);

it("extracts both strict amount limits without leaving comparison words in the query", () => {
  expect(searchIntent("Show expenses over 1,000 but less than 5000 this month", "2026-11-23", 4)).toMatchObject({
    terms: ["expense"], from: "2026-11-01", to: "2026-11-30",
    bounds: [{ comparison: "over", amount: "1000" }, { comparison: "less than", amount: "5000" }],
  });
});

it("understands the monthly rupee expense search", () => {
  expect(searchIntent("Show expenses less than 1000 rupees this month", "2026-11-23", 4)).toMatchObject({
    terms: ["expense"], from: "2026-11-01", to: "2026-11-30", currency: "INR",
    bounds: [{ comparison: "less than", amount: "1000" }],
  });
});

describe("periods", () => {
  it.each([
    ["sales today", "2026-12-28", "2026-12-28"],
    ["today's sales", "2026-12-28", "2026-12-28"],
    ["Sales yesterday", "2026-12-27", "2026-12-27"],
    ["sales this week", "2026-12-28", "2027-01-03"],
    ["sales last week", "2026-12-21", "2026-12-27"],
    ["sales last month", "2026-11-01", "2026-11-30"],
    ["sales this quarter", "2026-10-01", "2026-12-31"],
    ["sales last quarter", "2026-07-01", "2026-09-30"],
    ["sales this year", "2026-04-01", "2027-03-31"],
    ["sales last financial year", "2025-04-01", "2026-03-31"],
    ["sales fy 2025-26", "2025-04-01", "2026-03-31"],
    ["sales last 7 days", "2026-12-22", "2026-12-28"],
    ["sales last 3 months", "2026-10-01", "2026-12-28"],
    ["sales in november", "2026-11-01", "2026-11-30"],
    ["sales january", "2026-01-01", "2026-01-31"],
    ["sales nov 2025", "2025-11-01", "2025-11-30"],
    ["sales on 12 december 2026", "2026-12-12", "2026-12-12"],
    ["sales from 1 nov to 15 nov", "2026-11-01", "2026-11-15"],
    ["sales between october and november", "2026-10-01", "2026-11-30"],
    ["sales since 1 december", "2026-12-01", "2026-12-28"],
    ["sales tomorrow", "2026-12-29", "2026-12-29"],
  ])("%s", (q, from, to) => {
    expect(ask(q)).toMatchObject({ from, to, terms: ["sale"] });
  });

  it("keeps quarters right in a year that starts in January", () => {
    expect(searchIntent("sales this quarter", "2026-05-10", 1)).toMatchObject({ from: "2026-04-01", to: "2026-06-30" });
  });
  it("leaves words that only look like months alone", () => {
    expect(ask("may")).toMatchObject({ from: undefined, terms: ["may"] });
    expect(ask("jan enterprises")).toMatchObject({ from: undefined, terms: ["jan", "enterprise"] });
    expect(ask("INV/26-27/001")).toMatchObject({ from: undefined, terms: ["inv/26-27/001"] });
  });
  it("gives the same question for any date", () => {
    expect(ask("Sales today").anyDate).toBe("sales");
    expect(ask("sales last month over 500").anyDate).toBe("sales over 500");
    expect(ask("today").anyDate).toBeUndefined();
    expect(ask("sales").anyDate).toBeUndefined();
  });
});

describe("amounts and words", () => {
  it.each([
    ["payments over 1.5 lakh", [["over", "150000"]]],
    ["payments under 2 crore", [["under", "20000000"]]],
    ["payments above 5k", [["above", "5000"]]],
    ["payments between 1,000 and 5,000", [["at least", "1000"], ["at most", "5000"]]],
    ["payments over ₹1,00,000", [["over", "100000"]]],
    ["payments exactly 99.50", [["exactly", "99.50"]]],
  ])("%s", (q, bounds) => {
    const got = ask(q as string);
    expect(got.bounds.map((b) => [b.comparison, b.amount])).toEqual(bounds);
    expect(got.terms).toEqual(["payment"]);
  });
  it("reads a plain amount with commas as one number", () => {
    expect(ask("5,000").terms).toEqual(["5000"]);
    expect(ask("1,25,000 rent").terms).toEqual(["125000", "rent"]);
  });
  it("keeps quoted words together", () => {
    expect(ask("“office rent” bills").terms).toEqual(["office rent", "bill"]);
  });
  it("knows my own entries", () => {
    expect(ask("my expenses this month")).toMatchObject({ mine: true, terms: ["expense"] });
  });
  it("splits words joined by a slash but not numbers", () => {
    expect(ask("sales/purchases").terms).toEqual(["sale", "purchase"]);
  });
  it("searches for a filler word when it is all there is", () => {
    expect(ask("total").terms).toEqual(["total"]);
    expect(ask("total sales today").terms).toEqual(["sale"]);
  });
});

it("finds the shared start of singular and plural", () => {
  expect(["sales", "salaries", "categories", "gst", "tds", "business", "status", "pos", "rao"].map(stem)).toEqual(["sale", "salar", "categor", "gst", "tds", "business", "status", "pos", "rao"]);
});

it("offers a spelling only when a known word is close", () => {
  expect(didYouMean("saels tody")).toBe("sales today");
  expect(didYouMean("puchase ordrs")).toBe("purchase orders");
  expect(didYouMean("sales today")).toBeNull();
  expect(didYouMean("sale")).toBeNull();
  expect(didYouMean("Ramesh Traders")).toBeNull();
});
