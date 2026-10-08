import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider, LanguageSwitch } from "../src/lib/i18n";
import { SosMonitorProvider } from "../src/hooks/useSosMonitor";
import { SosCenter } from "../src/components/sos/SosCenter";
import { en } from "../src/locales/en";
import { ru } from "../src/locales/ru";

test("Russian SOS renders all labels and language selection has an explicit button action", () => {
  assert.deepEqual(Object.keys(ru.sos).sort(), Object.keys(en.sos).sort());
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => "ru", setItem: () => {} }
  });
  try {
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(SosMonitorProvider, null,
        React.createElement(SosCenter, { currentRole: "dispatcher", onClose: () => {} }))));
    assert.match(html, /[А-Яа-яЁё]/);
    assert.ok(!html.includes("sos."), "No untranslated SOS namespace keys");
    assert.match(html, /aria-label="Закрыть панель SOS"/);
    const language = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(LanguageSwitch)));
    assert.match(language, /aria-expanded="false"/);
    assert.match(language, /Русский \(RU\)/);
    assert.ok(!language.includes("group-hover:block"), "Do not require hover on touch devices");
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", { configurable: true, value: original });
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
