import test from "node:test";
import assert from "node:assert/strict";
import { reportRoute, createTrackReviewButtons } from "../../docs/js/components/track-review.js";
import { store } from "../../docs/js/core/store.js";

globalThis.Audio = class extends EventTarget {};
const { createTrackReports, currentFields, reportChanges } = await import("../../docs/js/views/track-reports.js");

const track = {
  id: "track-A", title: "Song", artists: ["One", "Two"], artistDisplay: "One, Two", type: "OP", typeNumber: 1,
  ytmVideoId: "OldVideo001", links: { spotify: "https://open.spotify.com/track/1234567890123456789012" },
  reviewVersion: "a".repeat(32), animeTitle: "Anime", duration: 195,
};

test("report URLs identify the chosen recording even if the radio advances", () => {
  assert.equal(reportRoute(track), "/requests?tab=reports&track=track-A");
  assert.equal(reportRoute({ ...track, alternatePlayback: true }), "/requests?tab=reports&track=track-A&played=OldVideo001");
  assert.equal(reportRoute(null), "/requests?tab=reports");
});

test("report form submits only changed fields and preserves multiple performers", () => {
  const initial = currentFields(track);
  assert.equal(initial.artist, "One, Two");
  assert.equal(initial.youtubeMusic, "https://music.youtube.com/watch?v=OldVideo001");
  assert.deepEqual(reportChanges(track, { ...initial, youtubeMusic: "", title: " Song " }), {});
  assert.deepEqual(reportChanges(track, { ...initial, artist: " Other ", typeNumber: "2" }),
    { artist: "Other", typeNumber: "2" });
});

// Minimal DOM for exercising the real form callbacks without starting a browser.
class Element {
  children = [];
  style = {};
  listeners = {};
  value = "";
  constructor(tag) { this.tag = tag; }
  setAttribute(key, value) { this[key] = value; }
  appendChild(el) { this.children.push(el); }
  append(...els) { this.children.push(...els); }
  replaceChildren(...els) { this.children = els; }
  addEventListener(key, fn) { this.listeners[key] = fn; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  find(test) {
    if (test(this)) return this;
    for (const child of this.children) {
      const hit = child.find?.(test);
      if (hit) return hit;
    }
  }
}

function setupDom(t) {
  const oldFetch = globalThis.fetch;
  const oldRadio = store.radio.current;
  const oldAdmin = store.session.isAdmin;
  const oldUser = store.session.user;
  t.after(() => {
    globalThis.fetch = oldFetch;
    store.radio.current = oldRadio;
    store.session.isAdmin = oldAdmin;
    store.session.user = oldUser;
    delete globalThis.Node;
    delete globalThis.document;
    delete globalThis.HTMLDialogElement;
  });
  globalThis.Node = Element;
  globalThis.HTMLDialogElement = Element;
  globalThis.document = {
    body: new Element("body"),
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    createTextNode: text => new Element(text), getElementById: () => null,
  };
}

test("review cards link the exact anime, artists and author and show local submission time", async (t) => {
  setupDom(t);
  store.session.isAdmin = true;
  const createdAt = "2026-12-23T15:07:00+00:00";
  const report = { status: "pending", changes: {}, createdAt };
  globalThis.fetch = async () => Response.json({ items: [{
    track: { ...track, animeId: "anime-1", artistIds: ["a", "b"] }, positive: 0, negative: 0,
    reports: [
      { ...report, author: { username: "Listener", name: "Listener" } },
      { ...report, author: { username: null, name: "Гість · Мандрівник" } },
    ],
  }] });
  const { grid, refresh } = createTrackReports(() => {});
  await refresh();
  const anime = grid.find(el => el.className === "anime-link");
  assert.equal(anime.href, "/catalog?q=Anime&anime=anime-1");
  assert.equal(grid.find(el => el.className === "anime-poster-link").href, anime.href);
  assert.ok(grid.find(el => el.href === "/artist/a").find(el => el.tag === "One"));
  assert.ok(grid.find(el => el.href === "/artist/b").find(el => el.tag === "Two"));
  assert.ok(grid.find(el => el.href === "/u/Listener").find(el => el.tag === "@Listener"));
  assert.ok(grid.find(el => el.tag === "Гість · Мандрівник"));
  const time = grid.find(el => el.tag === "time");
  assert.equal(time.datetime, new Date(createdAt).toISOString());
  const local = new Date(createdAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
  assert.ok(time.children[0].tag.includes(local));
});

test("admin can page through past decisions without changing the queue or seeing moderation actions", async (t) => {
  setupDom(t);
  store.session.isAdmin = true;
  const counts = [];
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    if (url === "/api/track-reviews") {
      return Response.json({ items: [{ track, reports: [], positive: 0, negative: 1 }] });
    }
    const params = new URL(url, "https://example.test").searchParams;
    const status = params.get("status");
    const page = Number(params.get("page"));
    const report = { status, createdAt: "2026-12-23T15:07:00Z", note: status + page,
      changes: { title: "New title" }, author: { name: "Гість" } };
    return Response.json({ items: [{ track, reports: [report] }], page, pages: 2, total: 26 });
  };
  const { grid, refresh } = createTrackReports(count => counts.push(count));
  const button = label => grid.find(el => el.tag === "button" && el.children.some(c => c.tag === label));
  await refresh();
  assert.ok(button("Змінити версію"));
  await button("Опрацьовані").listeners.click();
  assert.ok(grid.find(el => el.tag === "approved1"));
  assert.ok(grid.find(el => el.tag === "Скарг · 26"));
  for (const label of ["Змінити версію", "Підтвердити поточну версію", "Застосувати й верифікувати", "Відхилити"]) {
    assert.equal(button(label), undefined);
  }
  await button("Далі").listeners.click();
  assert.ok(grid.find(el => el.tag === "approved2"));
  await button("Відхилені").listeners.click();
  assert.ok(grid.find(el => el.tag === "rejected1"));
  assert.equal(requests.at(-1), "/api/admin/track-reports?status=rejected&page=1");
  assert.deepEqual(counts, [1]);
  await button("На перевірці").listeners.click();
  assert.ok(button("Змінити версію"));
  store.session.isAdmin = false;
  await refresh();
  assert.equal(grid.find(el => el.className === "selector-bar review-filters").hidden, true);
  assert.equal(requests.at(-1), "/api/track-reviews");
});

test("complaint stays attached to the selected song and shows the listener's status", async (t) => {
  setupDom(t);
  let posted;
  globalThis.fetch = async (url, options) => {
    if (url === "/api/tracks/track-A/review") return Response.json({ track });
    if (url === "/api/track-reviews") return Response.json({ items: [{ track, reports: [
      { id: "1", status: "pending", changes: {}, note: "Wrong song", createdAt: new Date().toISOString() },
    ] }] });
    posted = { url, method: options.method, body: JSON.parse(options.body) };
    return Response.json({ ok: true });
  };
  const { grid, selectTrack } = createTrackReports(() => {});
  await selectTrack(track.id);
  assert.equal(grid.find(el => el.id === "report-title").value, "Song");
  assert.equal(grid.find(el => el.id === "report-artist").value, "One, Two");
  store.radio.current = { id: "track-B" };
  grid.find(el => el.id === "report-note").value = "Wrong song";
  await grid.find(el => el.tag === "form").listeners.submit({ preventDefault() {} });
  assert.deepEqual(posted, { url: "/api/tracks/track-A/reports", method: "POST",
    body: { version: track.reviewVersion, note: "Wrong song", playedVideoId: null } });
  assert.ok(grid.find(el => el.tag === "На розгляді"));
  const [verify, report] = createTrackReviewButtons({ ...track, verified: true });
  assert.equal(verify.title, "Верифіковано адміністратором");
  assert.equal(report.title, "Поскаржитися на трек");
});

test("only explicit yes or no submits a listener vote for the displayed recording", async (t) => {
  setupDom(t);
  const votes = [];
  globalThis.fetch = async (url, options) => {
    if (url.endsWith("/review")) return Response.json({ track, myVote: false });
    votes.push([url, options.method, JSON.parse(options.body)]);
    return Response.json({ ok: true });
  };
  const [verify] = createTrackReviewButtons(track);
  await verify.listeners.click();
  const dialog = document.body.children[0];
  assert.ok(dialog.open);
  dialog.close();
  assert.equal(votes.length, 0);
  for (const label of ["Так, це він", "Ні, інший трек"]) {
    await verify.listeners.click();
    const button = document.body.children.at(-1).find(el =>
      el.tag === "button" && el.children.some(child => child.tag === label));
    await button.listeners.click();
  }
  assert.deepEqual(votes, [true, false].map(correct =>
    ["/api/tracks/track-A/vote", "PUT", { version: track.reviewVersion, correct }]));
});

test("report history distinguishes paid corrections from handled comments", async (t) => {
  setupDom(t);
  const row = { status: "approved", changes: {}, createdAt: new Date().toISOString() };
  let rewarded = false;
  globalThis.fetch = async () => Response.json({ items: [
    { track, reports: [{ ...row, rewarded, changes: rewarded ? { title: "Correct" } : {} }] },
  ] });
  const { grid, refresh } = createTrackReports(() => {});
  await refresh();
  assert.ok(grid.find(el => el.textContent?.includes("Увійдіть перед надсиланням")));
  store.session.user = { id: "listener" };
  await refresh();
  assert.ok(grid.find(el => el.textContent?.includes("Отримайте 1 пелюстку")));
  assert.equal(grid.find(el => el.tag === "+1 пелюстка"), undefined);
  rewarded = true;
  await refresh();
  assert.ok(grid.find(el => el.tag === "+1 пелюстка"));
});

test("admin verification skips the question and updates only the matching player", async (t) => {
  setupDom(t);
  store.session.isAdmin = true;
  store.radio.current = { ...track };
  const calls = [];
  globalThis.fetch = async (url, options) => {
    if (url.includes("/catalog")) return Response.json(store.catalog);
    calls.push([url, options.method, JSON.parse(options.body)]);
    return Response.json({ ok: true });
  };
  const [verify] = createTrackReviewButtons(store.radio.current, true);
  await verify.listeners.click();
  assert.equal(document.body.children.length, 0);
  assert.equal(store.radio.current.verified, true);
  assert.deepEqual(calls, [["/api/tracks/track-A/verify", "POST", { version: track.reviewVersion }]]);
});
