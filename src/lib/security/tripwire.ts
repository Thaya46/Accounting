/**
 * The first script on every page (inline in <head>, before any other script) while
 * the Super Admin has the strong check on (Bot protection).
 * It catches automation that hides from ordinary checks:
 *
 * - Selenium, undetected-chromedriver, SeleniumBase and nodriver find, read and
 *   click elements by pushing JavaScript into the page. That code has no web
 *   address in its stack trace ("<anonymous>:1:10"), while the site's own code
 *   always does ("https://…/_next/static/…"). Element lookups, reads and clicks
 *   made from such code trip the wire. A person typing into DevTools' console
 *   does the same thing and is treated the same way.
 * - undetected-chromedriver's patched driver logs "undetected chromedriver 1337!".
 * - Stealth plugins (playwright-stealth, puppeteer-extra-plugin-stealth) fake
 *   navigator and WebGL properties with JavaScript; real browsers' are native.
 *   Checked in Chromium browsers only, where the native form is known.
 * - Variables that drivers leave on window and document.
 *
 * When tripped it stores the reason on document[Symbol.for(TRIPWIRE_KEY)] and
 * fires TRIPWIRE_EVENT; AutomationGuard then shows "Banned" and reports it.
 */
export const TRIPWIRE_KEY = "bizacc.automation";
export const TRIPWIRE_EVENT = "bizacc:automation";

export const TRIPWIRE_SCRIPT = `(function () {
  "use strict";
  var K = Symbol.for(${JSON.stringify(TRIPWIRE_KEY)});
  if (document[K] !== undefined) return;
  var dispatch = EventTarget.prototype.dispatchEvent;
  var done = false;
  function trip(reason) {
    if (done) return;
    done = true;
    try { Object.defineProperty(document, K, { value: String(reason).slice(0, 300) }); } catch (e) {}
    try { dispatch.call(document, new CustomEvent(${JSON.stringify(TRIPWIRE_EVENT)}, { detail: String(reason) })); } catch (e) {}
  }

  // 1. Code pushed in by a driver: its nearest caller has no URL.
  // Chromium's stack format only ("Error" then "    at …" lines); other engines write stacks differently.
  var probe = {};
  if (typeof Error.captureStackTrace === "function") Error.captureStackTrace(probe);
  if (/^Error\\n\\s+at /.test(String(probe.stack))) {
    var BUILTIN = /\\((?:<anonymous>|native)\\)\\s*$/;
    var injectedCaller = function (self) {
      var h = {}, limit = Error.stackTraceLimit;
      Error.stackTraceLimit = 8;
      Error.captureStackTrace(h, self);
      Error.stackTraceLimit = limit;
      var lines = String(h.stack).split("\\n");
      for (var i = 1; i < lines.length; i++) {
        if (BUILTIN.test(lines[i])) continue;
        return lines[i].indexOf("://") < 0 ? lines[i].trim() : "";
      }
      return "";
    };
    var watch = function (proto, names, getter) {
      if (!proto) return;
      names.forEach(function (name) {
        var d = Object.getOwnPropertyDescriptor(proto, name);
        if (!d || !d.configurable) return;
        var original = getter ? d.get : d.value;
        if (typeof original !== "function") return;
        var wrapper = ({ [name]: function () {
          if (!done) {
            var who = injectedCaller(wrapper);
            if (who) trip("injected script used " + name + " (" + who.slice(0, 120) + ")");
          }
          return Reflect.apply(original, this, arguments);
        } })[name];
        if (getter) Object.defineProperty(proto, name, { get: wrapper, set: d.set, enumerable: d.enumerable, configurable: true });
        else Object.defineProperty(proto, name, { value: wrapper, writable: d.writable, enumerable: d.enumerable, configurable: true });
      });
    };
    var FIND = ["querySelector", "querySelectorAll", "getElementsByClassName", "getElementsByTagName"];
    watch(Document.prototype, FIND.concat(["getElementById", "getElementsByName", "evaluate", "elementFromPoint", "elementsFromPoint"]));
    watch(DocumentFragment.prototype, ["querySelector", "querySelectorAll", "getElementById"]);
    watch(Element.prototype, FIND.concat(["closest", "getClientRects", "scrollIntoView", "scrollIntoViewIfNeeded"]));
    watch(HTMLElement.prototype, ["click", "focus", "blur"]);
    watch(HTMLFormElement.prototype, ["submit", "requestSubmit"]);
    watch(EventTarget.prototype, ["dispatchEvent"]);
    watch(Element.prototype, ["outerHTML", "innerHTML"], true);
    watch(HTMLElement.prototype, ["innerText"], true);
    watch(Node.prototype, ["textContent"], true);
  }

  // 2. undetected-chromedriver's patched driver announces itself.
  var log = console.log;
  console.log = function () {
    for (var i = 0; i < arguments.length; i++)
      if (typeof arguments[i] === "string" && /chromedriver|undetected/i.test(arguments[i])) trip("chromedriver message in the console");
    return Reflect.apply(log, console, arguments);
  };

  // 3. Variables drivers leave behind.
  var DRIVER = /^(?:\\$?cdc_|\\$wdc_|\\$chrome_asyncScriptInfo|_selenium|callSelenium|_Selenium_IDE_Recorder|__webdriver|__driver_|__selenium|__fxdriver|__lastWatir|domAutomation|_phantom|callPhantom|__phantomas|__nightmare|__pw|__playwright|__puppeteer)/;
  function variables() {
    try {
      var names = Object.getOwnPropertyNames(window);
      for (var i = 0; i < names.length; i++) if (DRIVER.test(names[i])) return trip("automation variable " + names[i]);
      for (var k in document) if (/^\\$?cdc_|^\\$wdc_/.test(k)) return trip("automation variable " + k);
    } catch (e) {}
  }

  // 4. Properties stealth plugins fake (Chromium only: navigator.userAgentData).
  function stealth() {
    var nav = navigator;
    if (!nav.userAgentData) return;
    if (nav.webdriver !== false) return trip("navigator.webdriver is " + String(nav.webdriver));
    var frame = null, toStr = Function.prototype.toString;
    try {
      // A fresh realm's toString cannot have been patched by the stealth script.
      frame = document.createElement("iframe");
      frame.style.display = "none";
      (document.body || document.documentElement).appendChild(frame);
      if (frame.contentWindow) toStr = frame.contentWindow.Function.prototype.toString;
      var groups = [
        [Navigator.prototype, true, ["webdriver", "plugins", "mimeTypes", "languages", "hardwareConcurrency", "deviceMemory", "userAgent", "platform", "vendor", "maxTouchPoints"]],
        [window.Permissions && Permissions.prototype, false, ["query"]],
        [window.WebGLRenderingContext && WebGLRenderingContext.prototype, false, ["getParameter"]],
        [window.WebGL2RenderingContext && WebGL2RenderingContext.prototype, false, ["getParameter"]],
        [HTMLIFrameElement.prototype, true, ["contentWindow"]],
        [Function.prototype, false, ["toString"]],
      ];
      for (var g = 0; g < groups.length; g++) {
        var proto = groups[g][0], getter = groups[g][1], names = groups[g][2];
        if (!proto) continue;
        for (var n = 0; n < names.length; n++) {
          var name = names[n];
          if (proto === Navigator.prototype && Object.getOwnPropertyDescriptor(nav, name)) return trip("navigator." + name + " was redefined");
          var d = Object.getOwnPropertyDescriptor(proto, name);
          if (!d) { if (name === "webdriver") return trip("navigator.webdriver was removed"); continue; }
          var fn = getter ? d.get : d.value;
          if (typeof fn !== "function") return trip(name + " was replaced");
          if (toStr.call(fn) !== "function " + (getter ? "get " : "") + name + "() { [native code] }") return trip(name + " was faked");
        }
      }
    } catch (e) {
    } finally {
      if (frame) frame.remove();
    }
  }

  stealth();
  variables();
  document.addEventListener("DOMContentLoaded", variables);
  window.addEventListener("load", variables);
})();`;
