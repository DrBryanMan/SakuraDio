import test from "node:test";
import assert from "node:assert/strict";
import { store } from "../../docs/js/core/store.js";
import { connectWs } from "../../docs/js/core/ws.js";
import { chooseQueueVote, queuedTrackHint } from "../../docs/js/components/order-dialog.js";

// Exercise the dialog and outgoing requests without a live radio connection.
class Element {
  style = {};
  children = [];
  listeners = {};
  value = "";
  constructor(tag) { this.tag = tag; }
  setAttribute(key, value) { this[key] = value; }
  appendChild(el) { this.children.push(el); }
  append(...els) { this.children.push(...els); }
  replaceChildren(...els) { this.children = els; }
  addEventListener(key, fn) { this.listeners[key] = fn; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  find(tag) {
    if (this.tag === tag) return this;
    for (const child of this.children) {
      const hit = child.find(tag);
      if (hit) return hit;
    }
  }
}

const sent = [];
const item = { id: "track", title: "Song", queueItemId: "order" };
const dialog = () => document.body.children.at(-1);
globalThis.Node = globalThis.HTMLDialogElement = Element;
globalThis.document = {
  body: new Element("body"), createElement: tag => new Element(tag),
  createElementNS: (_, tag) => new Element(tag), createTextNode: text => new Element(text),
  getElementById: () => null,
};
globalThis.window = { location: { origin: "http://localhost" } };
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.WebSocket = class extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  send(data) { sent.push(JSON.parse(data)); }
};
const interval = globalThis.setInterval;
globalThis.setInterval = () => {};
connectWs();
globalThis.setInterval = interval;

test.beforeEach(() => {
  store.nick = "";
  store.session.user = null;
  store.radio.queue = [item];
  sent.length = 0;
  document.body.replaceChildren();
  globalThis.fetch = async (_, { body }) => Response.json({ guest: JSON.parse(body) });
});

test("unnamed listeners can sign in without casting a vote", async () => {
  store.nick = " ANONYMOUS ";
  assert.match(queuedTrackHint(), /увійдіть або вкажіть нік/);
  await chooseQueueVote(item, { support: true, regularOnly: true });
  dialog().children.at(-1).find("button").listeners.click();
  assert.ok(dialog().find("Реєстрація"));
  assert.deepEqual(sent, []);
});

test("saving a real nickname casts one ordinary vote for the selected order", async () => {
  await chooseQueueVote(item, { support: true });
  const form = dialog().find("form");
  for (const nick of [" ", " Анонім ", "Anonymous"]) {
    form.find("input").value = nick;
    await form.listeners.submit();
    assert.equal(dialog().open, true);
    assert.equal(sent.length, 0);
  }
  form.find("input").value = "  SakuraFan ";
  await form.listeners.submit();
  assert.equal(dialog().open, false);
  assert.equal(store.nick, "SakuraFan");
  assert.deepEqual(sent, [{
    type: "request", trackId: item.id, queueItemId: item.queueItemId,
    nick: "SakuraFan", target: null, message: null, blossom: false,
  }]);
});

test("a saved guest nickname skips the prompt", async () => {
  store.nick = "Listener";
  assert.doesNotMatch(queuedTrackHint(), /увійдіть/);
  await chooseQueueVote({ ...item, id: "other" }, { support: true, regularOnly: true });
  assert.equal(dialog(), undefined);
  assert.equal(sent[0].nick, "Listener");
});

test("a signed-in listener does not need a guest nickname", async () => {
  store.session.user = { id: "member", username: "Member" };
  assert.doesNotMatch(queuedTrackHint(), /увійдіть/);
  await chooseQueueVote({ ...item, id: "signed-in" }, { support: true, regularOnly: true });
  assert.equal(dialog(), undefined);
  assert.equal(sent[0].nick, "Member");
});

test("saving a nickname cannot vote for a replacement order or after dismissal", async () => {
  for (const dismiss of [false, true]) {
    store.nick = "";
    const target = { ...item, id: "pending-" + dismiss };
    store.radio.queue = [target];
    await chooseQueueVote(target, { support: true });
    dialog().find("input").value = "Listener";
    const pending = dialog().find("form").listeners.submit();
    if (dismiss) dialog().close();
    else store.radio.queue = [{ ...target, queueItemId: "new" }];
    await pending;
    assert.deepEqual(sent, []);
  }
});
