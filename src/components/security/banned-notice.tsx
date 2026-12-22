import { Ban, ShieldCheck } from "lucide-react";
import { DEFAULT_BOT_SETTINGS } from "@/lib/security/agents";

/**
 * What an automated browser sees. It says why on purpose as little as possible:
 * the reason is logged on the server, not shown to the bot. The Super Admin sets the words.
 */
export function BannedNotice({ titleId, textId, title = DEFAULT_BOT_SETTINGS.bannedTitle, message = DEFAULT_BOT_SETTINGS.bannedMessage }: { titleId?: string; textId?: string; title?: string; message?: string }) {
  return (
    <div className="w-full max-w-sm rounded-2xl border border-border bg-card px-8 pb-5 pt-9 text-center shadow-xl">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <Ban className="h-8 w-8" aria-hidden />
      </div>
      <h1 id={titleId} className="mt-5 text-3xl font-semibold tracking-tight text-destructive">
        {title}
      </h1>
      <p id={textId} className="mt-2 text-base text-muted-foreground">
        {message}
      </p>
      <p className="mt-8 flex items-center justify-center gap-1.5 border-t border-border pt-4 text-xs text-muted-foreground">
        <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
        Protected by BIZACC security system
      </p>
    </div>
  );
}
