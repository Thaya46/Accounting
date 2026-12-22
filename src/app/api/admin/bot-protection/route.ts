import { prisma } from "@/lib/db";
import { json, parseBody, route } from "@/lib/api";
import { audit, diff } from "@/lib/audit";
import { adminApi } from "@/lib/admin/server";
import { botProtectionSchema } from "@/lib/admin/schemas";
import { PLATFORM_DEFAULTS } from "@/lib/admin/queries";
import { forgetBotSettings } from "@/lib/security/settings";

/** PUT /api/admin/bot-protection: the bot and automation checks, the IP allow-list and the block screen's words (audited as BOT_PROTECTION_UPDATED). */
export const PUT = route(async (req) => {
  const { actor, meta } = await adminApi();
  const v = await parseBody(req, botProtectionSchema);
  const data = {
    botProtection: v.enabled,
    botBrowserMode: v.modes.BROWSER,
    botAiMode: v.modes.AI,
    botPageMode: v.modes.PAGE,
    botIdMode: v.modes.BOTID,
    botStrongMode: v.modes.STRONG,
    botAllowedIps: v.allowedIps,
    bannedTitle: v.bannedTitle,
    bannedMessage: v.bannedMessage,
  };
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.platformSettings.findUnique({ where: { id: "platform" } });
    const before = current
      ? {
          botProtection: current.botProtection, botBrowserMode: current.botBrowserMode, botAiMode: current.botAiMode, botPageMode: current.botPageMode,
          botIdMode: current.botIdMode, botStrongMode: current.botStrongMode, botAllowedIps: current.botAllowedIps, bannedTitle: current.bannedTitle, bannedMessage: current.bannedMessage,
        }
      : null;
    const changes = diff(before ?? {}, data);
    if (before && !changes.changed) return { changed: false };
    await tx.platformSettings.upsert({ where: { id: "platform" }, create: { id: "platform", ...PLATFORM_DEFAULTS, ...data }, update: data });
    await audit(tx, {
      workspaceId: null, actor, entityType: "PLATFORM_SETTINGS", entityId: "platform", action: "BOT_PROTECTION_UPDATED",
      before: changes.before, after: changes.after, ip: meta.ip, userAgent: meta.userAgent,
    });
    return { changed: true };
  });
  forgetBotSettings();
  return json(result);
});
