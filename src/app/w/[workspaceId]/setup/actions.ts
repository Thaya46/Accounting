"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { hideSetup, skipSetupStep } from "@/lib/workspaces/setup";
import { run } from "../payroll/helpers";

async function act(ws: string, f: () => Promise<string>): Promise<ActionResult> {
  const result = await run(f);
  if (result?.ok) for (const page of ["setup", "dashboard"]) revalidatePath(`/w/${ws}/${page}`);
  return result;
}

export async function skipStepAction(ws: string, id: string, skip: boolean): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  return act(ws, async () => {
    await skipSetupStep(ctx, id, skip);
    return skip ? "Taken off the list." : "Back on the list.";
  });
}

export async function hideSetupAction(ws: string, hidden: boolean): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  return act(ws, async () => {
    await hideSetup(ctx, hidden);
    return hidden ? "Hidden from the dashboard. Set up in the menu still has it." : "Shown on the dashboard again.";
  });
}
