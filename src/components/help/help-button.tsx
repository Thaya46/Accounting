"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Dialog as DialogPrimitive } from "radix-ui";
import { ArrowLeft, CircleHelp, X } from "lucide-react";
import type { HelpTopic } from "@/lib/help/topics";
import { SheetContent } from "@/components/ui/overlay";
import { HelpText } from "./help-text";

type Topics = typeof import("@/lib/help/topics");

/** The "?" at the top of every screen: help for that screen, without leaving it. F1 opens it too. */
export function HelpButton({ workspaceId, permissions, employee }: { workspaceId: string; permissions: string[]; employee: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = React.useState(false);
  // The text is only fetched once someone asks for it.
  const [lib, setLib] = React.useState<Topics | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [trail, setTrail] = React.useState<string[]>([]);
  const path = pathname.replace(`/w/${workspaceId}`, "") || "/";

  const show = React.useCallback(() => {
    setTrail([]);
    setOpen(true);
    setFailed(false);
    import("@/lib/help/topics").then(setLib, () => setFailed(true));
  }, []);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F1" || e.defaultPrevented) return;
      e.preventDefault();
      show();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show]);
  React.useEffect(() => setOpen(false), [pathname]);

  const who = { permissions, employee };
  const here = lib?.topicFor(path, who) ?? null;
  const topic: HelpTopic | null = trail.length ? (lib?.helpTopic(trail.at(-1)!) ?? null) : here;
  const related = topic && lib ? (topic.see ?? []).flatMap((id) => { const t = lib.helpTopic(id); return t && lib.mayRead(t, who) ? [t] : []; }) : [];
  const goTo = topic && trail.length ? (topic.href ?? topic.paths.find((p) => !p.includes("*"))) : null;

  return (
    <>
      <button onClick={show} className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Help for this page" title="Help for this page (F1)">
        <CircleHelp className="h-[18px] w-[18px]" />
      </button>
      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <SheetContent side="right" title="Help" className="w-[26rem] max-w-[92vw]">
          <div className="flex h-16 shrink-0 items-center gap-2 border-b border-border px-5">
            {trail.length > 0 && (
              <button onClick={() => setTrail((t) => t.slice(0, -1))} className="-ml-2 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="Back">
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <h2 className="min-w-0 flex-1 truncate font-semibold">{topic?.title ?? "Help"}</h2>
            <DialogPrimitive.Close className="-mr-2 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="Close">
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>
          <div className="flex-1 space-y-6 overflow-y-auto p-5 scrollbar-thin">
            {failed ? <p className="text-sm">The help couldn&apos;t be loaded. Check your connection and try again.</p> : !lib ? <p className="text-sm text-muted-foreground">Loading…</p> : topic ? <HelpText topic={topic} /> : <p className="text-sm text-muted-foreground">There is no help for this page yet. Search all the help instead.</p>}
            {goTo && (
              <Link href={`/w/${workspaceId}${goTo}`} className="inline-block text-sm font-medium text-primary hover:underline">
                Go to that page
              </Link>
            )}
            {related.length > 0 && (
              <div className="text-sm">
                <p className="mb-2 font-semibold">See also</p>
                <ul className="space-y-1.5">
                  {related.map((t) => (
                    <li key={t.id}>
                      <button onClick={() => setTrail((x) => [...x, t.id])} className="text-left text-primary hover:underline">
                        {t.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div className="border-t border-border p-4">
            <Link href={`/w/${workspaceId}/help`} onClick={() => setOpen(false)} className="text-sm font-medium text-primary hover:underline">
              Search all the help
            </Link>
          </div>
        </SheetContent>
      </DialogPrimitive.Root>
    </>
  );
}
