import Link from "next/link";
import { SELLER_ADDRESS_PROBLEM } from "@/lib/accounting/e-document-json";

/**
 * What stops an e-invoice or e-way bill file. The "your address" item links to
 * Settings → Invoice details for members who can change settings.
 */
export function EDocProblems({ workspaceId, problems, canOpenSettings }: { workspaceId: string; problems: string[]; canOpenSettings: boolean }) {
  return (
    <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
      {problems.map((p) => (
        <li key={p}>
          {p === SELLER_ADDRESS_PROBLEM && canOpenSettings ? (
            <>
              Your business address needs the city and a 6-digit PIN code, e.g. &quot;12 Main Road, Chennai 600001&quot;.{" "}
              <Link href={`/w/${workspaceId}/settings#invoice-details`} className="font-medium text-primary underline-offset-2 hover:underline">
                Add them in Invoice details
              </Link>
            </>
          ) : p === SELLER_ADDRESS_PROBLEM ? (
            "Your business address needs the city and a 6-digit PIN code. Ask an admin to add them in Settings → Invoice details."
          ) : (
            p
          )}
        </li>
      ))}
    </ul>
  );
}
