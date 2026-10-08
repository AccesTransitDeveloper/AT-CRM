import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createApp } from "../server.js";
import { db } from "../server/db.js";
import { syncEngine } from "../server/syncEngine.js";
import { operationalResponse, redactFinancialText } from "../server/financialVisibility.js";
import { calculateMtaPaymentBreakdown } from "../src/lib/mtaPayment.js";
import { I18nProvider } from "../src/lib/i18n.js";
import { SosMonitorProvider } from "../src/hooks/useSosMonitor.js";
import { Header } from "../src/components/Header.js";
import { OrdersView } from "../src/components/orders/OrdersView.js";
import { BrokersView } from "../src/components/brokers/BrokersView.js";
import { DriversView } from "../src/components/drivers/DriversView.js";
import { FinanceView } from "../src/components/finance/FinanceView.js";
import { AppReviewsTab } from "../src/components/analytics/AppReviewsTab.js";
import { initialBrokers, sampleSettlements } from "../server/db.js";

const trip = {
  id: "privacy-fixture-trip", orderNumber: "PRIVACY-TEST",
  passengerName: "Test Passenger", passengerPhone: "+1 555 000 0001",
  driverId: "fixture-driver", driverName: "Test Driver", driverPhone: "+1 555 000 0002",
  pickupAddress: "Test pickup", pickupNeighborhood: "Jamaica",
  dropoffAddress: "Test dropoff", dropoffNeighborhood: "Flushing",
  fareAmount: 50, rate: 45, copay: 5, atCommissionRate: 0.15,
  atCommissionAmount: 7.5, driverPayout: 37.5,
  brokerId: initialBrokers[0].id, brokerName: initialBrokers[0].name,
  type: "mta_broker", source: "broker", status: "created",
  brokerConfirmationStatus: "finding_driver", vehicleType: "WAV", requiresWav: true,
  createdAt: "2026-10-08T00:00:00Z", updatedAt: "2026-10-08T00:00:00Z"
};

function renderInLanguage(element: React.ReactElement, language: string) {
  const previous = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", { configurable: true,
    value: { getItem: () => language, setItem: () => {} } });
  try {
    return renderToStaticMarkup(React.createElement(I18nProvider, null, element));
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", { configurable: true, value: previous });
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

test("operational responses omit commission without changing stored financials, contacts or GPS", () => {
  const source = {
    trip, driver: { fullName: "Test Driver", phone: "+1 555 000 0002",
      email: "fixture@example.test", documents: { insurance: "/insurance.pdf" },
      totalDriverEarnings: 37.5, currentCommissionRate: 0.15 },
    stats: { totalAtCommission: 7.5, channels: [{ commission: 7.5, count: 1 }] },
    location: { latitude: 40.7, longitude: -73.8 }, discountValue: 15
  };
  const before = JSON.stringify(source);
  const result = operationalResponse(source);
  assert.doesNotMatch(JSON.stringify(result), /commission/i);
  assert.deepEqual(result.location, source.location);
  assert.deepEqual(result.driver.documents, source.driver.documents);
  assert.equal(result.driver.email, source.driver.email);
  assert.equal(result.driver.totalDriverEarnings, 37.5);
  assert.equal(result.trip.passengerPhone, trip.passengerPhone);
  assert.equal(result.trip.driverPhone, trip.driverPhone);
  assert.equal(result.trip.fareAmount, 50);
  assert.equal(result.trip.driverPayout, 37.5, "Driver earnings remain visible; only commission is withheld");
  assert.equal(result.discountValue, 15);
  assert.equal(JSON.stringify(source), before);
});

test("report filtering keeps promotional discounts and withholds commission amounts and formulae", () => {
  const report = redactFinancialText("15% Off airport rides.\nAT commission: $7.50 at 15%.\nСтавка комиссии 15%, сумма $7.50.\nMore WAV drivers needed.");
  assert.match(report, /15% Off/);
  assert.match(report, /More WAV/);
  assert.doesNotMatch(report, /commission|комисси|7.50/);
});

test("the new-order form's broker selector has no commission policy, even while the form is closed", () => {
  const source = readFileSync(new URL("../src/components/orders/OrdersView.tsx", import.meta.url), "utf8");
  const file = ts.createSourceFile("OrdersView.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let brokerOption = "";
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === "option" &&
      node.getText(file).includes("Default Copay")) brokerOption = node.getText(file);
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.match(brokerOption, /b\.name/);
  assert.match(brokerOption, /Default Copay/);
  assert.doesNotMatch(brokerOption, /commission|\bcomm\b|margin|15%/i);
});

test("metadata redaction preserves stored broker notes, driver documents and contact information", () => {
  const source = { name: "Test Broker", notes: "MTA paratransit channel with 15% guaranteed AT dispatch margin. Default copay $5.00 cash.",
    description: "AT Commission 15%. MTA dispatch.",
    driver: { fullName: "Test Driver", phone: "+1 555 000 0002",
      documents: { name: "commission-license.pdf", url: "/private/commission-license.pdf" } } };
  const before = JSON.stringify(source);
  const result = operationalResponse(source, false, true);
  assert.doesNotMatch(result.notes + result.description, /commission|margin|15%/i);
  assert.match(result.notes, /Default copay/);
  assert.equal(result.driver.fullName, source.driver.fullName);
  assert.equal(result.driver.phone, source.driver.phone);
  assert.deepEqual(result.driver.documents, source.driver.documents);
  assert.equal(JSON.stringify(source), before);
});

test("the commission formula and cash copay treatment stay unchanged", () => {
  const payment = calculateMtaPaymentBreakdown(45, 5);
  assert.equal(payment.totalFare, 50);
  assert.equal(payment.atCommission15Pct, 7.5);
  assert.equal(payment.driverPayout, 37.5);
  assert.equal(payment.atCommission15Pct + payment.driverPayout, payment.rate);
});

test("real CRM routes redact operations, protect Finance and preserve its full figures", async () => {
  const oldKey = process.env.DRIVER_APPLICATION_API_KEY;
  process.env.DRIVER_APPLICATION_API_KEY = "financial-visibility-test-key";
  const oldDrivers = syncEngine.syncDrivers, oldOrders = syncEngine.syncLiveOrders;
  const oldGetOrders = db.getOrders;
  syncEngine.syncDrivers = async () => ({ created: 0, updated: 0, total: 0 });
  syncEngine.syncLiveOrders = async () => ({ created: 0, updated: 0, total: 0 });
  db.getOrders = () => [trip as any];
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const orders = await (await fetch(`${base}/api/orders`)).json();
    assert.doesNotMatch(JSON.stringify(orders), /commission/i);
    assert.equal(orders[0].driverName, trip.driverName);
    const originalNotes = db.getBrokers().map(broker => broker.notes);
    const brokers = await (await fetch(`${base}/api/brokers`)).json();
    assert.doesNotMatch(JSON.stringify(brokers), /commission|комисси|margin|15%/i);
    assert.deepEqual(db.getBrokers().map(broker => broker.notes), originalNotes);
    const marketing = await (await fetch(`${base}/api/marketing/analytics`)).json();
    assert.doesNotMatch(JSON.stringify(marketing), /commission/i);
    const reports = await (await fetch(`${base}/api/marketing/reports`)).json();
    assert.doesNotMatch(JSON.stringify(reports), /commission|комисси/i);
    for (const appId of ["all", "driver_android", "driver_ios", "client_android", "client_ios"]) {
      const response = await fetch(`${base}/api/analytics/sentiment?appId=${appId}`);
      assert.equal(response.status, 200);
      const sentiment = await response.json();
      assert.doesNotMatch(JSON.stringify(sentiment), /commission|комисси|15%\s*Driver/i);
      for (const language of ["en", "ru"]) {
        const html = renderInLanguage(React.createElement(AppReviewsTab, {
          reviews: [], sentimentSummary: sentiment, selectedApp: appId as any, onRefresh: () => {}
        }), language);
        assert.match(html, /Top User Praises/);
        assert.doesNotMatch(html, /commission|комисси|15%\s*Driver/i);
      }
    }
    for (const path of ["metadata", "recommendations", "funnel", "sources", "reviews"]) {
      const response = await fetch(`${base}/api/analytics/${path}?appId=all`);
      assert.equal(response.status, 200);
      assert.doesNotMatch(JSON.stringify(await response.json()), /commission|комисси/i);
    }
    for (const path of ["overview", "settlements", "referrals/commission-logs"]) {
      const denied = await fetch(`${base}/api/finance/${path}`, { headers: { "x-user-role": "admin" } });
      assert.equal(denied.status, 401, "Browser role is not staff authentication");
      assert.match(denied.headers.get("cache-control")!, /no-store/);
    }
    const finance = await fetch(`${base}/api/finance/overview`, {
      headers: { "x-api-key": "financial-visibility-test-key" }
    });
    assert.equal(finance.status, 200);
    const full = await finance.json();
    assert.equal(full.orders[0].atCommissionAmount, 7.5);
    assert.equal(full.orders[0].driverPayout, 37.5);
    assert.ok(Array.isArray(full.settlements));
    assert.match(finance.headers.get("cache-control")!, /private, no-store/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    syncEngine.syncDrivers = oldDrivers; syncEngine.syncLiveOrders = oldOrders;
    db.getOrders = oldGetOrders;
    if (oldKey === undefined) delete process.env.DRIVER_APPLICATION_API_KEY;
    else process.env.DRIVER_APPLICATION_API_KEY = oldKey;
  }
});

test("RU/EN rendered operations never show commission; Finance still shows it", () => {
  const oldStorage = globalThis.localStorage;
  try {
    for (const language of ["en", "ru"]) {
      Object.defineProperty(globalThis, "localStorage", { configurable: true,
        value: { getItem: () => language, setItem: () => {} } });
      const render = (element: React.ReactElement) => renderToStaticMarkup(
        React.createElement(I18nProvider, null,
          React.createElement(SosMonitorProvider, null, element)));
      const noop = async () => {};
      for (const role of ["admin", "dispatcher", "finance"] as const) {
        const props = { currentRole: role, orders: operationalResponse([trip]), drivers: [],
          brokers: operationalResponse(initialBrokers), onCreateOrder: noop,
          onUpdateStatus: noop, onAssignDriver: noop, onDeleteOrder: noop };
        assert.doesNotMatch(render(React.createElement(OrdersView, props)), /commission|комисси|15%\s*AT/i);
        assert.doesNotMatch(render(React.createElement(BrokersView, {
          ...props, onCreateBroker: noop, onUpdateOrderStatus: noop
        })), /commission|комисси|15%\s*AT/i);
      }
      const driver = { id: "fixture-driver", fullName: "Test Driver", phone: "+1 555 000 0002",
        email: "fixture@example.test", tlcLicenseNumber: "TEST-TLC", vehiclePlate: "TEST-PLATE",
        vehicleType: "WAV", vehicleMakeModel: "Test vehicle", rating: 4.9, totalTrips: 1,
        operatingBoroughs: ["Jamaica"], status: "active", isOnline: true };
      const driverHtml = render(React.createElement(DriversView, {
        drivers: [driver as any], currentRole: "admin", onUpdateStatus: noop,
        onCreateDriver: noop, onUpdateDriver: noop, onDeleteDriver: noop, onFetchTrips: async () => []
      }));
      assert.match(driverHtml, /Test Driver/);
      assert.match(driverHtml, /\+1 555 000 0002/);
      assert.match(driverHtml, /TEST-TLC/);
      assert.doesNotMatch(driverHtml, /commission|комисси/i);
      const finance = render(React.createElement(FinanceView, { currentRole: "admin",
        stats: null, settlements: sampleSettlements, orders: [trip as any],
        onUpdateSettlementStatus: noop }));
      assert.match(finance, /15% Commission/);
      assert.match(finance, /btn-finance-export-mta-csv/);
      const header = render(React.createElement(Header, { currentRole: "admin",
        onRoleChange: () => {}, stats: null, onRefresh: () => {}, isLoading: false,
        isAiAgentOpen: false, onToggleAiAgentOpen: () => {}, isAiAgentActive: false,
        onToggleAiAgentActive: () => {} }));
      assert.doesNotMatch(header, /15%|commission|комисси/i);
    }
  } finally {
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", { configurable: true, value: oldStorage });
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
