import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import test from 'node:test';
import { AdminPanelClient, adminPanelClient } from '../server/adminPanelClient';
import { db } from '../server/db';
import { createApp } from '../server';

const fixtureDirectory = new URL('./fixtures/admin-panel/', import.meta.url);

async function fixture(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(new URL(name, fixtureDirectory), 'utf8'));
}

function response(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

const testEnvironmentKeys = [
  'AT_ADMIN_API_BASE_URL',
  'AT_ADMIN_HISTORY_API_BASE_URL',
  'AT_ADMIN_USERNAME',
  'AT_ADMIN_PASSWORD',
  'AT_ADMIN_DRIVER_TYPE'
] as const;

function configureTestClient(overrides: Record<string, string> = {}): {
  client: AdminPanelClient;
  restoreEnvironment: () => void;
} {
  const previousValues = new Map(
    testEnvironmentKeys.map((key) => [key, process.env[key]])
  );
  Object.assign(process.env, {
    AT_ADMIN_API_BASE_URL: 'http://127.0.0.1:4100',
    AT_ADMIN_HISTORY_API_BASE_URL: 'http://127.0.0.1:4101',
    AT_ADMIN_USERNAME: 'fixture-admin@example.invalid',
    AT_ADMIN_PASSWORD: 'fixture-admin-password',
    AT_ADMIN_DRIVER_TYPE: '3',
    ...overrides
  });
  return {
    client: new AdminPanelClient(),
    restoreEnvironment: () => {
      for (const [key, value] of previousValues) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };
}

function installFixtureFetch(
  driverPages: Record<string, unknown>[],
  bookingPages: Record<string, unknown>[]
): { calls: URL[]; restore: () => void } {
  const originalFetch = globalThis.fetch;
  const calls: URL[] = [];

  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input instanceof URL ? input.toString() : input instanceof Request ? input.url : input);
    calls.push(url);

    if (url.pathname === '/api/auth/get_token') {
      return response({}, 200, { authorization: 'Bearer fixture-device-token' });
    }
    if (url.pathname === '/api/auth/signin') {
      return response({}, 200, { authorization: 'Bearer fixture-access-token' });
    }
    if (url.pathname === '/api/user/3') {
      return response(driverPages[Number(url.searchParams.get('page')) - 1] || { code: 200, data: { users: [] } });
    }
    if (url.pathname === '/api/booking_history') {
      return response(bookingPages[Number(url.searchParams.get('page')) - 1] || { code: 200, data: { bookings: [] } });
    }

    throw new Error(`Unexpected Admin Panel request: ${init?.method || 'GET'} ${url}`);
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    }
  };
}

test('maps paginated, redacted driver fixtures and numeric driver statuses', { concurrency: false }, async () => {
  const { client, restoreEnvironment } = configureTestClient();
  const fetchMock = installFixtureFetch(
    [await fixture('drivers-page-1.json'), await fixture('drivers-page-2.json')],
    []
  );

  try {
    const drivers = await client.fetchDrivers({ limit: 2 });

    assert.deepEqual(
      drivers.map((driver) => [driver.id, driver.status]),
      [
        ['driver-fixture-active', 'active'],
        ['driver-fixture-inactive', 'suspended'],
        ['driver-fixture-pending', 'pending_approval'],
        ['driver-fixture-rejected', 'rejected']
      ]
    );
    assert.equal(fetchMock.calls.filter((url) => url.pathname === '/api/user/3').length, 3);
    assert.equal(drivers[0].vehicle?.is_wheelchair_accessible, true);
  } finally {
    fetchMock.restore();
    restoreEnvironment();
  }
});

test('maps paginated booking-history fixtures and numeric booking statuses', { concurrency: false }, async () => {
  const { client, restoreEnvironment } = configureTestClient();
  const fetchMock = installFixtureFetch(
    [],
    [
      await fixture('booking-history-page-1.json'),
      await fixture('booking-history-page-2.json'),
      await fixture('booking-history-page-3.json')
    ]
  );

  try {
    const bookings = await client.fetchLiveOrders({ limit: 2 });

    assert.deepEqual(
      bookings.map((booking) => [booking.id, booking.status]),
      [
        ['booking-fixture-requested', 'NEW'],
        ['booking-fixture-assigned', 'ACCEPTED'],
        ['booking-fixture-en-route', 'EN_ROUTE'],
        ['booking-fixture-on-trip', 'ON_TRIP'],
        ['booking-fixture-completed', 'COMPLETED'],
        ['booking-fixture-cancelled', 'CANCELLED']
      ]
    );
    assert.equal(fetchMock.calls.filter((url) => url.pathname === '/api/booking_history').length, 4);
    assert.equal(bookings[4].completed_at, '2026-08-21T09:30:00.000Z');
  } finally {
    fetchMock.restore();
    restoreEnvironment();
  }
});

test('stops when a full page repeats instead of looping duplicate records', { concurrency: false }, async () => {
  const { client, restoreEnvironment } = configureTestClient();
  const duplicatePage = await fixture('drivers-page-1.json');
  const fetchMock = installFixtureFetch([duplicatePage, duplicatePage], []);

  try {
    await assert.rejects(
      () => client.fetchDrivers({ limit: 2 }),
      /returned a duplicate page; synchronization stopped to prevent a loop/
    );
  } finally {
    fetchMock.restore();
    restoreEnvironment();
  }
});

test('blocks insecure remote Admin Panel URLs while allowing localhost test endpoints', { concurrency: false }, () => {
  const { client, restoreEnvironment } = configureTestClient();
  const secureUrlCheck = (client as unknown as {
    assertSecureServiceUrl(url: string, serviceName: string): void;
  }).assertSecureServiceUrl.bind(client);

  try {
    assert.throws(
      () => secureUrlCheck('http://admin.example.invalid', 'Admin API'),
      /Insecure HTTP protocol blocked/
    );
    assert.doesNotThrow(() => secureUrlCheck('http://127.0.0.1:4100', 'Admin API'));
    assert.doesNotThrow(() => secureUrlCheck('https://admin.example.invalid', 'Admin API'));
  } finally {
    restoreEnvironment();
  }
});

test('redacts credentials from authentication failures and audit status', { concurrency: false }, async () => {
  const username = 'fixture-admin@example.invalid';
  const password = 'fixture-admin-password';
  const { client, restoreEnvironment } = configureTestClient({
    AT_ADMIN_USERNAME: username,
    AT_ADMIN_PASSWORD: password
  });
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () => {
    throw new Error(`upstream rejected username=${username} password=${password} authorization=Bearer sensitive-token`);
  }) as typeof fetch;

  try {
    const result = await client.authenticate();
    const details = JSON.stringify({
      message: result.message,
      lastError: client.getStatus().sync.lastError,
      logs: client.getLogs()
    });

    assert.equal(result.success, false);
    assert.doesNotMatch(details, new RegExp(username));
    assert.doesNotMatch(details, new RegExp(password));
    assert.doesNotMatch(details, /sensitive-token/);
    assert.match(details, /\[REDACTED\]/);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment();
  }
});

test('does not commit the local driver status when upstream PATCH fails', { concurrency: false }, async () => {
  const { driverStorage } = await import("../server/driverStorage.js");
  const originalLoad = driverStorage.load;
  const originalKey = process.env.DRIVER_APPLICATION_API_KEY;
  process.env.DRIVER_APPLICATION_API_KEY ||= "upstream-status-unit-test-only-key";
  driverStorage.load = async () => ({ drivers: [], documents: [] });
  const driver = db.createDriver({
    id: 'driver-upstream-patch-fixture',
    externalId: 'admin-driver-upstream-patch-fixture',
    fullName: 'Fixture Driver',
    phone: '5550999',
    tlcLicenseNumber: 'REDACTED-TLC-999',
    vehicleType: 'WAV',
    vehicleMakeModel: 'Fixture Vehicle',
    vehiclePlate: 'REDACTED-999',
    vehicleYear: 2024,
    isWheelchairAccessible: true,
    status: 'active'
  });
  const originalPushStatusUpdate = adminPanelClient.pushDriverStatusUpdate;
  adminPanelClient.pushDriverStatusUpdate = async () => false;

  const app = createApp();
  const server = await new Promise<Server>((resolve) => {
    const listener = createServer(app);
    listener.listen(0, '127.0.0.1', () => resolve(listener));
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const result = await fetch(`http://127.0.0.1:${address.port}/api/drivers/${driver.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.DRIVER_APPLICATION_API_KEY! },
      body: JSON.stringify({ status: 'suspended', rejectionReason: 'Fixture rejection' })
    });

    assert.equal(result.status, 502);
    assert.equal(db.getDriverById(driver.id)?.status, 'active');
  } finally {
    adminPanelClient.pushDriverStatusUpdate = originalPushStatusUpdate;
    driverStorage.load = originalLoad;
    if (originalKey === undefined) delete process.env.DRIVER_APPLICATION_API_KEY;
    else process.env.DRIVER_APPLICATION_API_KEY = originalKey;
    db.deleteDriver(driver.id);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});