import type { AccountType } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { conflict } from "@/lib/errors";
import type { ServiceCtx } from "./transactions";

export type LedgerSpec = { name: string; type: AccountType; subtype: string | null; groups: readonly string[]; description: string };

/**
 * Finds a ledger the app posts to on its own (by code, then by name), or makes it the first time
 * it is needed, under the first of `groups` the workspace has.
 */
export async function ensureLedger(tx: Tx, ctx: ServiceCtx, code: string, spec: LedgerSpec) {
  const workspaceId = ctx.workspace.id;
  const found =
    (await tx.account.findFirst({ where: { workspaceId, code, type: spec.type } })) ??
    (spec.subtype ? await tx.account.findFirst({ where: { workspaceId, type: spec.type, subtype: spec.subtype, name: spec.name } }) : null) ??
    (await tx.account.findFirst({ where: { workspaceId, name: spec.name, type: spec.type } }));
  if (found) {
    if (!found.isActive) throw conflict(`The ${found.name} ledger is inactive. Make it active again in the chart of accounts first.`);
    return found;
  }
  let accountCode = code;
  for (let n = 2; await tx.account.findFirst({ where: { workspaceId, code: accountCode }, select: { id: true } }); n++) accountCode = `${code}-${n}`;
  let name = spec.name;
  for (let n = 2; await tx.account.findFirst({ where: { workspaceId, name }, select: { id: true } }); n++) name = `${spec.name} ${n}`;
  const groups = await tx.accountGroup.findMany({ where: { workspaceId, name: { in: [...spec.groups] } } });
  const group = spec.groups.map((g) => groups.find((x) => x.name === g)).find(Boolean);
  const account = await tx.account.create({
    data: { workspaceId, code: accountCode, name, type: spec.type, subtype: spec.subtype, isSystem: true, groupId: group?.id ?? null, description: spec.description },
  });
  await audit(tx, { workspaceId, actor: ctx.actor, entityType: "ACCOUNT", entityId: account.id, action: "CREATED", after: account, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  return account;
}
