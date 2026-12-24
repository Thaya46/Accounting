"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";

export type PageErrorProps = { error: Error & { digest?: string }; reset: () => void };

/** Tells the Super Admin about a page that broke in the browser. One with a digest failed on the server, which has reported it. */
export function useReportError(error: Error & { digest?: string }) {
  React.useEffect(() => {
    console.error(error);
    if (error.digest) return;
    // A plain fetch: whatever it answers, this page stays as it is (apiFetch would go to the sign-in page).
    const body = { name: String(error.name).slice(0, 100), message: String(error.message).slice(0, 2000), stack: String(error.stack ?? "").slice(0, 8000), path: window.location.pathname.slice(0, 500) };
    void fetch("/api/problems", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin", keepalive: true }).catch(() => {});
  }, [error]);
}

/** Safety net for a page that fails: the sidebar stays and the page can be retried. */
export function PageError({ error, reset }: PageErrorProps) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  useReportError(error);

  return (
    <div role="alert" className="flex min-h-[60dvh] items-center justify-center">
      <EmptyState
        icon={TriangleAlert}
        title="This page couldn't be loaded"
        description={`Something went wrong on our side. Try again in a moment.${error.digest ? ` If it keeps happening, quote reference ${error.digest}.` : ""}`}
        action={
          // refresh() fetches the page again from the server; reset() alone would re-show the failed one.
          <Button
            loading={pending}
            onClick={() =>
              startTransition(() => {
                router.refresh();
                reset();
              })
            }
          >
            Try again
          </Button>
        }
      />
    </div>
  );
}
