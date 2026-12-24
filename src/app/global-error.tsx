"use client";

import "./globals.css";
import { useReportError, type PageErrorProps } from "@/components/shell/page-error";

/** The last safety net, when even the frame around every page fails. */
export default function GlobalError({ error }: PageErrorProps) {
  useReportError(error);
  return (
    <html lang="en">
      <body className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
        <main role="alert" className="max-w-md text-center">
          <h1 className="text-xl font-semibold">BIZACC couldn&apos;t be loaded</h1>
          <p className="mt-2 text-sm text-muted-foreground">Something went wrong on our side. Try again in a moment.{error.digest ? ` If it keeps happening, quote reference ${error.digest}.` : ""}</p>
          <button onClick={() => window.location.reload()} className="mt-6 rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-white">
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
