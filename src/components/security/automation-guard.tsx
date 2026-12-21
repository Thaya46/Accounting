"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { ShieldAlert } from "lucide-react";

/**
 * In-page signs that a browser is being driven by a program rather than a
 * person: the WebDriver flag (Selenium, Playwright, Puppeteer), headless Chrome,
 * the variables automation drivers leave behind, and the elements the Claude in
 * Chrome agent adds while it works. Stealth tools hide most of these, so Vercel
 * BotID checks every save on the server as well.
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

export function AutomationGuard() {
  const [reason, setReason] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (reason) return;
    const check = () => {
      const found = automationSignal();
      if (found) setReason(found);
    };
    check();
    // Agents attach after the page loads: watch for their elements and re-check now and then.
    const observer = new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n instanceof Element && (n.matches(AGENT_SELECTOR) || n.querySelector(AGENT_SELECTOR))) return setReason("An AI browser agent is controlling this page.");
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const timer = window.setInterval(check, 3000);
    return () => {
      observer.disconnect();
      window.clearInterval(timer);
    };
  }, [reason]);

  // Once detected, nothing behind the notice can be used.
  React.useEffect(() => {
    if (!reason) return;
    const others = [...document.body.children].filter((el) => !el.hasAttribute("data-automation-notice") && !el.id.startsWith("claude-agent-")) as HTMLElement[];
    for (const el of others) el.inert = true;
    return () => {
      for (const el of others) el.inert = false;
    };
  }, [reason]);

  if (!reason) return null;
  return createPortal(
    <div data-automation-notice="" className="fixed inset-0 z-[2147483646] flex items-center justify-center bg-background/95 p-6 backdrop-blur-sm">
      <div role="alertdialog" aria-modal="true" aria-labelledby="automation-title" aria-describedby="automation-text" className="w-full max-w-md rounded-2xl border border-border bg-card p-8 shadow-xl">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-expense/10 text-expense">
          <ShieldAlert className="h-6 w-6" aria-hidden />
        </div>
        <p className="text-xs font-semibold uppercase tracking-wide text-expense">Access blocked</p>
        <h1 id="automation-title" className="mt-1 text-2xl font-semibold">Automation detected</h1>
        <p id="automation-text" className="mt-3 text-sm leading-relaxed text-muted-foreground">
          BIZACC can only be used by a person in an ordinary browser. Automated browsers and AI agents (Selenium, Playwright, Puppeteer, headless Chrome, Claude in Chrome, ChatGPT agent and similar) are blocked.
        </p>
        <p className="mt-3 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">{reason}</p>
        <p className="mt-3 text-sm text-muted-foreground">Stop the automation tool, then reload the page.</p>
        <button type="button" onClick={() => window.location.reload()} className="mt-5 inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Reload the page
        </button>
      </div>
    </div>,
    document.body,
  );
}
