import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { todayInTimeZone } from "@/lib/dates";
import { claimCategories } from "@/lib/accounting/expense-claims";
import { PageHeader } from "@/components/ui/feedback";
import { loadMe, NotLinked } from "../../guard";
import { ClaimEditor } from "../editor";

export const metadata = { title: "New expense claim" };

export default async function NewClaim({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const { ctx, me } = await loadMe(ws);
  if (!me) return <><PageHeader title="New expense claim" /><NotLinked company={ctx.workspace.companyName} /></>;
  return (
    <>
      <Link href={`/w/${ws}/me/claims`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> My expense claims
      </Link>
      <PageHeader title="New expense claim" description="Add each expense and a photo of its bill, then send it." />
      <ClaimEditor workspaceId={ws} claim={null} categories={await claimCategories(ws)} today={todayInTimeZone(ctx.workspace.timeZone)} currency={ctx.workspace.defaultCurrency} />
    </>
  );
}
