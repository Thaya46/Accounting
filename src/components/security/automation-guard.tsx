"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { BannedNotice } from "./banned-notice";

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
      <div role="alertdialog" aria-modal="true" aria-labelledby="banned-title" aria-describedby="banned-text" className="flex w-full justify-center">
        <BannedNotice titleId="banned-title" textId="banned-text" />
      </div>
    </div>,
    document.body,
  );
}
