import test from "node:test";
import assert from "node:assert/strict";
import { fetchCatalog } from "../../docs/js/core/api.js";
import { store } from "../../docs/js/core/store.js";

test("save and WebSocket announcements share one fetch per catalog revision", async () => {
  const originalFetch = globalThis.fetch;
  const originalCatalog = store.catalog;
  const urls = [];
  globalThis.fetch = async url => {
    urls.push(url);
    return Response.json({ catalogVersion: 12, base: store.catalog.catalogVersion, changes: {} });
  };
  try {
    store.catalog = { loaded: true, catalogVersion: 11, animes: [], releases: [], artists: [] };
    await Promise.all([fetchCatalog(12), fetchCatalog(12)]);
    await fetchCatalog(12);
    assert.equal(store.catalog.catalogVersion, 12);
    assert.deepEqual(urls, ["/api/catalog/changes?since=11"]);
    await fetchCatalog();
    assert.equal(urls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    store.catalog = originalCatalog;
  }
});
