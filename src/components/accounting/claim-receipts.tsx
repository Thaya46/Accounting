import { FileText } from "lucide-react";

/** The photos and PDFs behind a claim, each opening in full in a new tab. */
export function ClaimReceipts({ workspaceId, claimId, receipts }: { workspaceId: string; claimId: string; receipts: { id: string; name: string; contentType: string }[] }) {
  if (!receipts.length) return <p className="text-sm text-muted-foreground">No bills were added.</p>;
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {receipts.map((r) => {
        const url = `/api/w/${workspaceId}/claims/${claimId}/receipts/${r.id}`;
        return (
          <li key={r.id}>
            <a href={url} target="_blank" rel="noopener" className="block overflow-hidden rounded-xl border transition-colors hover:border-primary" title={r.name}>
              {r.contentType === "application/pdf" ? (
                <span className="flex h-28 items-center justify-center bg-muted">
                  <FileText className="h-8 w-8 text-muted-foreground" aria-hidden />
                </span>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={url} alt="" loading="lazy" className="h-28 w-full bg-muted object-cover" />
              )}
              <span className="block truncate px-2.5 py-1.5 text-xs">{r.name}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
