"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import type { BotMode } from "@/lib/security/agents";
import { TRIPWIRE_EVENT, TRIPWIRE_KEY } from "@/lib/security/tripwire";
import { BannedNotice } from "./banned-notice";

/**
 * In-page signs that a browser is being driven by a program rather than a person.
 *
 * The in-page check: the WebDriver flag (Selenium, Playwright, Puppeteer), headless
 * Chrome, the variables automation drivers leave behind, and the elements the
 * Claude in Chrome agent adds while it works.
 *
 * The strong check (off unless the Super Admin turns it on): the tripwire script in
 * <head> (src/lib/security/tripwire.ts) for undetected-chromedriver and stealth
 * plugins, and Claude in Chrome's hidden overlay.
 *
 * Each is BLOCK (show the Banned screen and report), LOG (report only) or OFF.
 */
const DRIVER_GLOBALS = [
  "_selenium", "callSelenium", "_Selenium_IDE_Recorder", "__webdriver_script_fn", "__driver_evaluate", "__webdriver_evaluate", "__selenium_evaluate",
  "__fxdriver_evaluate", "__driver_unwrapped", "__webdriver_unwrapped", "__selenium_unwrapped", "__fxdriver_unwrapped", "__webdriverFunc",
  "domAutomation", "domAutomationController", "__lastWatirAlert", "__lastWatirConfirm", "__lastWatirPrompt", "_phantom", "callPhantom", "__phantomas",
  "__nightmare", "__playwright__binding__", "__pwInitScripts",
];
const DRIVER_KEY = /^\$?cdc_|^\$wdc_|^\$chrome_asyncScriptInfo/;
const AGENT_SELECTOR = '[id^="claude-agent-"]';
const AGENT_GLOBAL = /^__claude/i;

export function automationSignal(): string | null {
  const nav = navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } };
  if (nav.webdriver === true) return "The browser reports that it is controlled by automation (WebDriver).";
  const brands = nav.userAgentData?.brands?.map((b) => b.brand).join(" ") ?? "";
  if (/HeadlessChrome|HeadlessEdg/i.test(nav.userAgent) || /HeadlessChrome|HeadlessEdg/i.test(brands)) return "This is a headless browser.";
  if (/Electron\/|\bClaude\/\d/.test(nav.userAgent)) return "This is an app's built-in browser, not an ordinary browser.";
  const w = window as unknown as Record<string, unknown>;
  if (DRIVER_GLOBALS.some((k) => k in w)) return "An automation driver is attached to this page.";
  if (Object.getOwnPropertyNames(window).some((k) => DRIVER_KEY.test(k))) return "An automation driver is attached to this page.";
  for (const k in document) if (DRIVER_KEY.test(k)) return "An automation driver is attached to this page.";
  const root = document.documentElement;
  if (["webdriver", "selenium", "driver"].some((a) => root.hasAttribute(a))) return "An automation driver is attached to this page.";
  if (document.querySelector(AGENT_SELECTOR)) return "An AI browser agent is controlling this page.";
  // Left by Claude's page-reading tools (Claude in Chrome and Claude's own browser).
  if (Object.getOwnPropertyNames(window).some((k) => AGENT_GLOBAL.test(k))) return "An AI browser agent is reading this page.";
  return null;
}

/**
 * Claude in Chrome (extension 1.0.120 and later) keeps its glow, stop button and
 * cursor in a closed shadow root on an empty <div> with no attributes, directly
 * under <body>, and strips any attribute added to it. It appears only once the
 * agent starts working on the tab. Without attributes or content such a div can
 * only be display: contents through its own shadow root's :host rule, so that
 * shape gives it away without touching it.
 */
function hiddenAgentBox(): boolean {
  for (const root of [document.body, document.documentElement]) {
    if (!root) continue;
    for (const el of Array.from(root.children)) {
      if (el.tagName !== "DIV" || el.attributes.length > 0 || el.childNodes.length > 0) continue;
      if (getComputedStyle(el).display === "contents") return true;
    }
  }
  return false;
}

export function strongSignal(): string | null {
  const tripped = (document as unknown as Record<symbol, unknown>)[Symbol.for(TRIPWIRE_KEY)];
  if (typeof tripped === "string") return tripped;
  if (hiddenAgentBox()) return "An AI browser agent's hidden overlay is on this page.";
  return null;
}

export type GuardSettings = { page: BotMode; strong: BotMode; title: string; message: string };
type Catch = { check: "PAGE" | "STRONG"; reason: string };

export function AutomationGuard({ settings }: { settings: GuardSettings }) {
  const [caught, setCaught] = React.useState<Catch | null>(null);
  const reported = React.useRef(new Set<string>());
  const { page, strong } = settings;

  React.useEffect(() => {
    if (caught || (page === "OFF" && strong === "OFF")) return;
    const found = (c: Catch) => {
      // Each check is reported once per page; only a blocking check shows the screen.
      if (!reported.current.has(c.check)) {
        reported.current.add(c.check);
        void fetch("/api/security/report", {
          method: "POST",
          keepalive: true,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ check: c.check, reason: c.reason, path: window.location.pathname }),
        }).catch(() => {});
      }
      if ((c.check === "PAGE" ? page : strong) === "BLOCK") setCaught(c);
    };
    const check = () => {
      if (strong !== "OFF" && !reported.current.has("STRONG")) {
        const reason = strongSignal();
        if (reason) return found({ check: "STRONG", reason });
      }
      if (page !== "OFF" && !reported.current.has("PAGE")) {
        const reason = automationSignal();
        if (reason) return found({ check: "PAGE", reason });
      }
    };
    check();
    // Agents attach after the page loads: watch for their elements and re-check now and then.
    const observer = new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes) {
          if (!(n instanceof Element)) continue;
          if (page !== "OFF" && (n.matches(AGENT_SELECTOR) || n.querySelector(AGENT_SELECTOR))) return found({ check: "PAGE", reason: "An AI browser agent is controlling this page." });
          // Anything added straight under <body> or <html> gets the full check (agent overlays go there).
          if (n.parentNode === document.body || n.parentNode === document.documentElement) return check();
        }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const onTrip = (e: Event) => found({ check: "STRONG", reason: String((e as CustomEvent).detail ?? "tripwire") });
    if (strong !== "OFF") document.addEventListener(TRIPWIRE_EVENT, onTrip);
    const timer = window.setInterval(check, 3000);
    return () => {
      observer.disconnect();
      document.removeEventListener(TRIPWIRE_EVENT, onTrip);
      window.clearInterval(timer);
    };
  }, [caught, page, strong]);

  // Once caught, nothing behind the notice can be used.
  React.useEffect(() => {
    if (!caught) return;
    const others = [...document.body.children].filter((el) => !el.hasAttribute("data-automation-notice") && !el.id.startsWith("claude-agent-")) as HTMLElement[];
    for (const el of others) el.inert = true;
    return () => {
      for (const el of others) el.inert = false;
    };
  }, [caught]);

  if (!caught) return null;
  return createPortal(
    <div data-automation-notice="" className="fixed inset-0 z-[2147483646] flex items-center justify-center bg-background/95 p-6 backdrop-blur-sm">
      <div role="alertdialog" aria-modal="true" aria-labelledby="banned-title" aria-describedby="banned-text" className="flex w-full justify-center">
        <BannedNotice titleId="banned-title" textId="banned-text" title={settings.title} message={settings.message} />
      </div>
    </div>,
    document.body,
  );
}
