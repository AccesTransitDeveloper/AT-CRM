import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { classifySupportMessage } from "../server/supportClassification.js";
import { createApp } from "../server.js";

test("support classifies the first message in Russian and English without inventing unknown issues", () => {
  assert.equal(classifySupportMessage("У меня списали деньги дважды").category, "fare_dispute");
  assert.equal(classifySupportMessage("My driver is late, I have waited 30 minutes").category, "trip_delay");
  assert.equal(classifySupportMessage("I forgot my password").category, "account_access");
  assert.equal(classifySupportMessage("Не могу загрузить документ страховки").category, "documents");
  assert.equal(classifySupportMessage("Emergency, we had an accident").priority, "urgent");
  assert.equal(classifySupportMessage("Здравствуйте").category, "other");
});
const configured = Boolean(process.env.EXTERNAL_DATABASE_URL && process.env.DRIVER_APPLICATION_API_KEY);
test("persistent support: identity isolation, both directions, private notes, retries, receipts and restart", { skip: !configured }, async () => {
  let server: Server | undefined;
  const marker = `support-test-${randomUUID()}`;
  const ids: string[] = [];
  const headers = { "Content-Type": "application/json", "x-api-key": process.env.DRIVER_APPLICATION_API_KEY! };
  async function start() {
    server = createApp().listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as any).port}`;
  }
  async function stop() {
    if (server) await new Promise<void>((resolve, reject) => server!.close(e => e ? reject(e) : resolve()));
  }
  let base = await start();
  async function req(path: string, method = "GET", body?: object) {
    const response = await fetch(base + path, {
      method, headers, ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: response.status, data: await response.json() };
  }
  const driver = `/api/external/support/driver/${marker}/chats`;
  const passenger = `/api/external/support/passenger/${marker}/chats`;
  try {
    assert.equal((await fetch(base + "/api/support/tickets")).status, 401);
    assert.equal((await fetch(base + driver, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 401);
    const input = { userName: "Synthetic support driver", message: "Не получил деньги за поездку", requestId: marker };
    const created = await req(driver, "POST", input);
    assert.equal(created.status, 201);
    const chat = created.data; ids.push(chat.id);
    assert.equal(chat.category, "fare_dispute");
    assert.equal(chat.userId, marker);
    assert.equal(chat.messages.length, 1);
    assert.equal(chat.messages[0].senderRole, "driver");
    const staffCreated = await req("/api/support/tickets", "POST", {
      ...input, userType: "driver", userId: marker, requestId: `${marker}-staff`
    });
    assert.equal(staffCreated.status, 201); ids.push(staffCreated.data.id);
    assert.equal(staffCreated.data.messages[0].senderRole, "support_agent");
    const replay = await req(driver, "POST", input);
    assert.equal(replay.data.id, chat.id);
    assert.equal(replay.data.messages.length, 1);
    assert.equal((await req(driver, "POST", { ...input, message: "different" })).status, 409);
    const other = await req(passenger, "POST", { ...input, message: "My driver is late" });
    assert.equal(other.status, 201); ids.push(other.data.id);
    assert.notEqual(other.data.id, chat.id);
    assert.equal(other.data.category, "trip_delay");
    assert.equal((await req(`${passenger}/${chat.id}`)).status, 404);
    assert.equal((await req(`${passenger}/${chat.id}/messages`, "POST", { content: "Cross-role attack" })).status, 404);
    const staff = `/api/support/tickets/${chat.id}`;
    assert.equal((await req(staff, "PUT", { status: "invalid" })).status, 400);
    const answered = await req(staff + "/messages", "POST", { content: "We are checking your payment", clientMessageId: "reply-1" });
    assert.equal(answered.status, 201);
    assert.equal(answered.data.status, "in_progress");
    const replySequence = answered.data.messages.at(-1).sequence;
    const duplicate = await req(staff + "/messages", "POST", { content: "We are checking your payment", clientMessageId: "reply-1" });
    assert.equal(duplicate.data.messages.length, 2);
    assert.equal((await req(staff + "/messages", "POST", { content: "Changed reply", clientMessageId: "reply-1" })).status, 409);
    await req(staff + "/messages", "POST", { content: "PRIVATE INTERNAL NOTE", isInternalNote: true });
    let publicChat = await req(`${driver}/${chat.id}`);
    assert.equal(publicChat.data.messages.length, 2);
    assert.equal(publicChat.data.unreadByClient, 1);
    assert.ok(!JSON.stringify(publicChat.data).includes("PRIVATE INTERNAL NOTE"));
    const list = await req(driver);
    assert.ok(!JSON.stringify(list.data).includes("PRIVATE INTERNAL NOTE"));
    await req(`${driver}/${chat.id}/read`, "POST", { throughSequence: replySequence });
    assert.equal((await req(`${driver}/${chat.id}`)).data.unreadByClient, 0);
    await req(staff, "PUT", { status: "resolved", category: "other", assignedTo: "Synthetic agent" });
    const followup = await req(`${driver}/${chat.id}/messages`, "POST", {
      content: "The problem is still there", clientMessageId: "client-2",
      senderRole: "support_agent", isInternalNote: true
    });
    assert.equal(followup.data.status, "open");
    assert.equal(followup.data.messages.at(-1).senderRole, "driver");
    assert.equal(followup.data.messages.at(-1).isInternalNote, false);
    const earlySequence = chat.messages[0].sequence;
    await req(staff + "/read", "POST", { throughSequence: earlySequence });
    assert.equal((await req(staff)).data.unreadBySupport, 1);
    // Cookies alone must never grant access to the external, server-to-server API.
    const login = await fetch(base + "/api/driver-storage/session", { method: "POST", headers, body: JSON.stringify({ key: process.env.DRIVER_APPLICATION_API_KEY }) });
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await fetch(base + driver, { headers: { cookie } })).status, 401);
    assert.equal((await fetch(base + staff, { method: "PUT", headers: { cookie, "Content-Type": "application/json" }, body: '{"status":"closed"}' })).status, 403);
    await stop(); base = await start();
    publicChat = await req(`${driver}/${chat.id}`);
    assert.equal(publicChat.data.messages.length, 3);
    assert.equal(publicChat.data.category, "other");
    assert.equal((await req(staff)).data.assignedTo, "Synthetic agent");
    // Check paging and that notes cannot crowd public messages out of a page.
    const sql = neon(process.env.EXTERNAL_DATABASE_URL!);
    await sql.transaction(Array.from({ length: 102 }, (_, i) =>
      sql`INSERT INTO crm_support_messages (id,ticket_id,sender_name,sender_role,content)
        VALUES (${`paging-${marker}-${i}`},${chat.id},'Synthetic support driver','driver',${`Paging test ${i}`})`
    ));
    const page = await req(`${driver}/${chat.id}`);
    assert.equal(page.data.messages.length, 100);
    assert.equal(page.data.hasMoreMessages, true);
    const older = await req(`${driver}/${chat.id}?before=${page.data.messages[0].sequence}`);
    assert.equal(older.data.messages.length, 5);
    assert.equal(older.data.hasMoreMessages, false);
  } finally {
    await stop();
    const sql = neon(process.env.EXTERNAL_DATABASE_URL!);
    // Delete only synthetic identities created by this test; cascading removes their messages.
    await sql`DELETE FROM crm_support_tickets WHERE external_user_id=${marker}`;
  }
});