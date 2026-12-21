/** Apply a patch to the immutable catalog used as its base, preserving server sort order. */
export function mergeCatalogChanges(base, delta) {
  if (delta.base !== base.catalogVersion) throw new Error("Catalog version mismatch");
  const result = { catalogVersion: delta.catalogVersion };
  for (const group of ["animes", "releases", "artists"]) {
    const patch = delta.changes[group];
    if (!patch) {
      result[group] = base[group];
      continue;
    }
    const rows = new Map(base[group].map(row => [row.id, row]));
    for (const id of patch.deleted) rows.delete(id);
    for (const row of patch.updated) rows.set(row.id, row);
    const order = patch.order ?? Array.from(rows.keys());
    if (order.length !== rows.size || new Set(order).size !== rows.size || order.some(id => !rows.has(id))) {
      throw new Error("Incomplete catalog patch");
    }
    result[group] = order.map(id => rows.get(id));
  }
  return result;
}
