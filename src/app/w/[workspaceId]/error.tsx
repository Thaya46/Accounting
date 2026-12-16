"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";

/** Safety net for a workspace page that fails: the sidebar stays and the page can be retried. */
export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();

  React.useEffect(() => {
    console.error(error);
  }, [error]);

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
