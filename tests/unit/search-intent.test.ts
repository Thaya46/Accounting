import { expect, it } from "vitest";
import { searchIntent } from "@/lib/search/intent";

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
