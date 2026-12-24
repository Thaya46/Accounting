"use client";

import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { openPayslipAction } from "./actions";

/** Asks for the employee's PAN or date of birth before showing the payslip. */
export function PayslipDoor({ token, company, lock }: { token: string; company: string; lock: "PAN" | "DOB" }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-[#eef1f6] p-6 text-[#111827] [color-scheme:light]">
      <div className="w-full max-w-sm rounded-xl bg-white p-6 shadow-lg">
        <p className="text-sm text-[#4b5563]">{company}</p>
        <h1 className="mt-1 text-lg font-semibold">Open your payslip</h1>
        <ActionForm customMessage action={openPayslipAction.bind(null, token)} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="answer" className="text-sm font-medium">
              {lock === "PAN" ? "Your PAN" : "Your date of birth"}
            </label>
            <input
              id="answer" name="answer" required autoComplete="off" {...(lock === "PAN" ? { maxLength: 14, autoCapitalize: "characters", spellCheck: false } : { type: "date" })}
              className={`h-10 w-full rounded-lg border border-[#d1d5db] bg-white px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-[#0151ac] ${lock === "PAN" ? "font-mono uppercase" : ""}`}
            />
            <p className="text-xs text-[#6b7280]">As your employer has it. It keeps your salary private if someone else opens this link.</p>
          </div>
          <SubmitButton className="w-full bg-[#0151ac] text-white hover:bg-[#01458f]">Open</SubmitButton>
          <ActionMessage />
        </ActionForm>
      </div>
    </main>
  );
}
