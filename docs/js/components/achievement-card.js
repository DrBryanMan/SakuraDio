/** Collectible Achievement Card (Variant B3) + Achievements Profile Section. */

import { h, icon } from "../core/dom.js";
import { mediaUrl } from "../core/config.js";
import { t } from "../i18n/uk.js";
import {
  filterAndSortAchievements,
  formatOwnersPct,
  formatUnlockedDate,
  getTierMaterial,
  isImageIconUrl,
  normalizeAchievementItem,
  summarizeAchievements,
  toRomanTier,
} from "../core/achievement-logic.js";
import { openFluentDialog } from "./dialog.js";

function renderMedalVisual(item) {
  if (item.status === "secret") {
    return icon("lock");
  }
  const raw = String(item.icon || "").trim();
  if (!raw) {
    return icon("trophy");
  }
  if (isImageIconUrl(raw)) {
    const resolved = raw.startsWith("data:") ? raw : mediaUrl(raw);
    const img = h("img", {
      src: resolved,
      alt: "",
      class: "ach-medal-img",
      loading: "lazy",
      decoding: "async",
    });
    img.addEventListener("error", () => {
      img.replaceWith(icon("trophy"));
    });
    return img;
  }
  if (raw.startsWith("icon:")) {
    const iconName = raw.slice(5).trim();
    return icon(iconName || "trophy");
  }
  return h("span", { class: "ach-medal-glyph", "aria-hidden": "true" }, raw);
}

function getTierMaterialLabel(material) {
  return t.achievements.tierMaterials[material] || t.achievements.tierMaterials.none;
}

function renderCrystalsRow(item) {
  const dict = t.achievements;
  if (item.status === "secret") {
    return h("div", { class: "ach-onetime-tag is-muted" }, `🔒 ${dict.status.secret}`);
  }
  if (!item.isTiered) {
    return h(
      "div",
      { class: `ach-onetime-tag${item.status === "locked" ? " is-muted" : ""}` },
      `★ ${dict.oneTimeShort}`,
    );
  }
  const gems = Array.from({ length: item.maxTier }, (_, idx) => {
    const lvl = idx + 1;
    const filled = lvl <= item.tier;
    const mat = getTierMaterial(lvl);
    return h(
      "span",
      {
        class: `ach-crystal${filled ? ` is-filled is-mat-${mat}` : ""}`,
        title: `${dict.tierShort(toRomanTier(lvl))} · ${getTierMaterialLabel(mat)}`,
        "aria-hidden": "true",
      },
      filled ? "◆" : "◇",
    );
  });
  return h(
    "div",
    {
      class: "ach-crystals",
      title: dict.tierProgress(item.tier, item.maxTier),
      "aria-label": dict.tierProgress(item.tier, item.maxTier),
    },
    ...gems,
  );
}

function getRarityLabel(item) {
  const dict = t.achievements;
  if (item.status === "secret") return dict.secretTag;
  return dict.rarity[item.rarity] || dict.rarity.common;
}

function getStatusLabel(status) {
  return t.achievements.status[status] || t.achievements.status.locked;
}

function getTypeCaption(item) {
  const dict = t.achievements;
  if (item.isTiered) {
    if (item.tier > 0) {
      const matLabel = getTierMaterialLabel(item.tierMaterial);
      return item.isMaxTier ? `${matLabel} · ${dict.maxTag}` : matLabel;
    }
    return `0 / ${item.maxTier}`;
  }
  return item.status === "unlocked" ? dict.status.unlocked : dict.oneTimeLabel;
}

function getCategoryLabel(category) {
  if (!category) return "";
  return t.achievements.categories[category] || category;
}

/**
 * Open a Fluent detail dialog for an achievement card.
 */
export function openAchievementDetailDialog(rawItem) {
  const item = normalizeAchievementItem(rawItem);
  const dict = t.achievements;
  const isSecret = item.status === "secret";
  const visualRarity = isSecret || item.status === "locked" ? "common" : item.rarity;
  const title = isSecret && !item.title ? dict.secretTitle : item.title || dict.secretTitle;
  const description = isSecret && !item.description ? dict.secretDescription : item.description;
  const categoryLabel = getCategoryLabel(item.category);
  const subtitleParts = [categoryLabel, getTypeCaption(item)].filter(Boolean);
  const ownersStr = formatOwnersPct(item.ownersPct);
  const dateStr = formatUnlockedDate(item.unlockedAt);

  const metaPills = h(
    "div",
    { class: "ach-dialog-pills" },
    h("span", { class: "ach-dialog-rarity" }, getRarityLabel(item)),
    h("span", { class: `ach-dialog-status is-${item.status}` }, getStatusLabel(item.status)),
    item.rewardPetals > 0
      ? h("span", { class: "ach-petals-chip num" }, `🌸 +${item.rewardPetals}`)
      : null,
  );

  const isMaster = !isSecret && item.isTiered && item.isMaxTier;
  const matClass = !isSecret && item.isTiered && item.tier > 0 ? ` is-mat-${item.tierMaterial}` : "";

  const hero = h(
    "div",
    { class: "ach-dialog-hero" },
    h(
      "div",
      { class: `ach-medal-wrap is-lg${isMaster ? " is-master" : ""}` },
      isMaster ? h("span", { class: "ach-crown", "aria-hidden": "true" }, "👑") : null,
      h("div", { class: "ach-medal" }, renderMedalVisual(item)),
    ),
    renderCrystalsRow(item),
    metaPills,
    description ? h("p", { class: "ach-dialog-desc" }, description) : null,
  );

  const progressSection = !isSecret
    ? h(
        "div",
        { class: "ach-dialog-progress" },
        h(
          "div",
          { class: "ach-progress-meta num" },
          h("span", null, `${dict.progressLabel}: ${item.progress} / ${item.target}`),
          h("strong", null, `${item.pct}%`),
        ),
        h(
          "div",
          {
            class: "ach-progress-track",
            role: "progressbar",
            "aria-valuenow": String(item.pct),
            "aria-valuemin": "0",
            "aria-valuemax": "100",
          },
          h("div", { class: "ach-progress-fill", style: { "--ach-pct": `${item.pct}%` } }),
        ),
      )
    : null;

  let tiersSection = null;
  if (!isSecret && item.isTiered) {
    const tierRows = item.tiers?.length
      ? item.tiers.map((tr, idx) => {
          const level = idx + 1;
          const done = level <= item.tier;
          const label = tr.label || dict.tierShort(toRomanTier(level));
          const targetTxt = tr.target ? `${tr.target}` : "";
          const petalsTxt = tr.rewardPetals > 0 ? `🌸 +${tr.rewardPetals}` : "";
          return h(
            "div",
            { class: `ach-tier-step${done ? " is-done" : ""}` },
            h("span", { class: "ach-tier-step-num num" }, toRomanTier(level)),
            h("span", { class: "ach-tier-step-label" }, label),
            targetTxt ? h("span", { class: "ach-tier-step-target num" }, targetTxt) : null,
            petalsTxt ? h("span", { class: "ach-tier-step-petals num" }, petalsTxt) : null,
          );
        })
      : Array.from({ length: item.maxTier }, (_, idx) => {
          const level = idx + 1;
          const done = level <= item.tier;
          return h(
            "div",
            { class: `ach-tier-step${done ? " is-done" : ""}` },
            h("span", { class: "ach-tier-step-num num" }, toRomanTier(level)),
            h("span", { class: "ach-tier-step-label" }, dict.tierShort(toRomanTier(level))),
            h("span", { class: "ach-tier-step-state" }, done ? dict.status.unlocked : dict.status.locked),
          );
        });

    tiersSection = h(
      "div",
      { class: "ach-dialog-tiers" },
      h("div", { class: "ach-dialog-section-title" }, dict.tiersHeading),
      h("div", { class: "ach-tier-steps-list" }, ...tierRows),
    );
  }

  const facts = [];
  if (dateStr) facts.push(h("div", { class: "ach-dialog-fact" }, h("span", null, dict.unlockedDateLabel), h("strong", null, dateStr)));
  if (ownersStr) facts.push(h("div", { class: "ach-dialog-fact" }, h("span", null, dict.ownersLabel), h("strong", { class: "num" }, ownersStr)));

  const factsSection = facts.length ? h("div", { class: "ach-dialog-facts" }, ...facts) : null;

  const dialogContent = h(
    "div",
    { class: `ach-dialog-content is-${visualRarity} is-${item.status}${matClass}${isMaster ? " is-master" : ""}` },
    hero,
    progressSection,
    tiersSection,
    factsSection,
  );

  const dlg = openFluentDialog({
    title,
    subtitle: subtitleParts.join(" · "),
    body: [dialogContent],
    footer: [
      h("button", { type: "button", class: "btn accent", onclick: () => dlg.close() }, t.common.close),
    ],
  });
  return dlg;
}

/**
 * Render a single Collectible Achievement Card (Variant B3).
 */
export function createAchievementCardEl(
  rawItem,
  {
    interactive = true,
    showPetals = true,
    showOwners = true,
    showDate = true,
    onSelect = null,
    preNormalized = false,
  } = {},
) {
  const item = preNormalized ? rawItem : normalizeAchievementItem(rawItem);
  const dict = t.achievements;
  const isSecret = item.status === "secret";
  const isMaster = !isSecret && item.isTiered && item.isMaxTier;
  const matClass = !isSecret && item.isTiered && item.tier > 0 ? ` is-mat-${item.tierMaterial}` : "";
  const visualRarity = isSecret || item.status === "locked" ? "common" : item.rarity;

  const titleText = isSecret && !item.title ? dict.secretTitle : item.title || dict.secretTitle;
  const descText = isSecret && !item.description ? dict.secretDescription : item.description;
  const categoryLabel = getCategoryLabel(item.category);
  const subtitleText = [categoryLabel, getTypeCaption(item)].filter(Boolean).join(" · ");

  const ownersStr = showOwners ? formatOwnersPct(item.ownersPct) : "";
  const dateStr = showDate && item.status === "unlocked" ? formatUnlockedDate(item.unlockedAt) : "";

  const handleActivate = () => {
    if (typeof onSelect === "function") {
      onSelect(item);
    } else {
      openAchievementDetailDialog(item);
    }
  };

  const cardAttrs = {
    class: `card ach-card is-${visualRarity} is-${item.status}${matClass}${isMaster ? " is-master" : ""}${interactive ? " is-interactive" : ""}`,
    dataset: {
      achievementId: item.id,
      rarity: item.rarity,
      status: item.status,
      tierMaterial: item.tierMaterial,
    },
  };
  if (interactive) {
    cardAttrs.tabindex = "0";
    cardAttrs.role = "button";
    cardAttrs["aria-label"] = `${titleText} — ${getStatusLabel(item.status)}`;
    cardAttrs.onclick = handleActivate;
    cardAttrs.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleActivate();
      }
    };
  }

  return h(
    "article",
    cardAttrs,
    isMaster ? h("div", { class: "ach-max-bar", "aria-hidden": "true" }) : null,
    // Top collectible emblem stage (uniform rarity gradient)
    h(
      "div",
      { class: "ach-stage" },
      h(
        "div",
        { class: "ach-stage-top" },
        h("span", { class: "ach-rarity-label" }, getRarityLabel(item)),
        showPetals && item.rewardPetals > 0
          ? h("span", { class: "ach-petals-chip num", title: dict.petalsRewardTitle(item.rewardPetals) }, `🌸 +${item.rewardPetals}`)
          : null,
      ),
      h(
        "div",
        { class: `ach-medal-wrap${isMaster ? " is-master" : ""}` },
        isMaster ? h("span", { class: "ach-crown", "aria-hidden": "true", title: dict.masterStatus }, "👑") : null,
        h("div", { class: "ach-medal", "aria-hidden": "true" }, renderMedalVisual(item)),
      ),
      renderCrystalsRow(item),
      h("h3", { class: "ach-title", title: titleText }, titleText),
      subtitleText ? h("span", { class: "ach-subtitle", title: subtitleText }, subtitleText) : null,
    ),
    // Body + progress + footer
    h(
      "div",
      { class: "ach-body" },
      descText ? h("p", { class: "ach-desc" }, descText) : null,
      h(
        "div",
        { class: "ach-bottom" },
        !isSecret
          ? h(
              "div",
              { class: "ach-progress" },
              h(
                "div",
                { class: "ach-progress-meta num" },
                h("span", null, `${item.progress}/${item.target}`),
                h("strong", null, `${item.pct}%`),
              ),
              h(
                "div",
                {
                  class: "ach-progress-track",
                  role: "progressbar",
                  "aria-label": `${titleText}: ${item.pct}%`,
                  "aria-valuenow": String(item.pct),
                  "aria-valuemin": "0",
                  "aria-valuemax": "100",
                },
                h("div", { class: "ach-progress-fill", style: { "--ach-pct": `${item.pct}%` } }),
              ),
            )
          : null,
        h(
          "div",
          { class: "ach-foot" },
          h(
            "span",
            { class: `ach-status is-${item.status}` },
            dateStr ? `✓ ${dateStr}` : getStatusLabel(item.status),
          ),
          ownersStr ? h("span", { class: "ach-owners num", title: dict.ownersLabel }, dict.ownersShort(ownersStr)) : null,
        ),
      ),
    ),
  );
}

/**
 * Render the complete Achievements profile section (summary header + filter bar + B3 card grid).
 */
export function renderAchievementsSection(
  items = [],
  {
    initialFilter = "all",
    onFilterChange = null,
    onSelect = null,
    showPetals = true,
    showOwners = true,
    showDate = true,
  } = {},
) {
  const dict = t.achievements;
  const sortedAll = filterAndSortAchievements(items);
  const summary = summarizeAchievements(sortedAll);
  let activeFilter = initialFilter;

  const gridHost = h("div", { class: "ach-grid-host" });

  const filterDefs = [
    { id: "all", label: dict.filterAll, count: summary.total },
    { id: "unlocked", label: dict.filterUnlocked, count: summary.unlocked },
    { id: "in_progress", label: dict.filterInProgress, count: summary.inProgress },
    { id: "locked", label: dict.filterLocked, count: summary.locked + summary.secret },
  ];

  const renderGrid = () => {
    const visible =
      activeFilter === "all"
        ? sortedAll
        : activeFilter === "locked"
        ? sortedAll.filter((a) => a.status === "locked" || a.status === "secret")
        : sortedAll.filter((a) => a.status === activeFilter);
    if (!visible.length) {
      gridHost.replaceChildren(
        h(
          "div",
          { class: "empty ach-empty-filter" },
          icon("trophy"),
          h("p", null, dict.emptyFilter),
        ),
      );
      return;
    }
    gridHost.replaceChildren(
      h(
        "div",
        { class: "ach-grid" },
        ...visible.map((ach) =>
          createAchievementCardEl(ach, {
            onSelect,
            showPetals,
            showOwners,
            showDate,
            preNormalized: true,
          }),
        ),
      ),
    );
  };

  const filterBtns = filterDefs.map((def) =>
    h(
      "button",
      {
        type: "button",
        role: "radio",
        "aria-checked": String(activeFilter === def.id),
        onclick: () => {
          if (activeFilter === def.id) return;
          activeFilter = def.id;
          if (typeof onFilterChange === "function") onFilterChange(activeFilter);
          filterBtns.forEach((btn, idx) =>
            btn.setAttribute("aria-checked", String(filterDefs[idx].id === activeFilter)),
          );
          renderGrid();
        },
      },
      def.label,
      h("span", { class: "ach-filter-count num" }, String(def.count)),
    ),
  );

  renderGrid();

  return h(
    "section",
    { class: "card ach-section" },
    h(
      "div",
      { class: "card-head ach-section-head" },
      h(
        "div",
        { class: "ach-head-title" },
        h("h2", null, icon("trophy"), dict.title),
        h(
          "span",
          { class: "ach-summary-pill num" },
          dict.summaryCount(summary.unlocked, summary.total, summary.pct),
        ),
        showPetals && summary.earnedPetals > 0
          ? h("span", { class: "ach-petals-chip num" }, `🌸 ${summary.earnedPetals}`)
          : null,
      ),
      h(
        "div",
        { class: "segmented ach-filter-bar", role: "radiogroup", "aria-label": dict.filterAriaLabel },
        ...filterBtns,
      ),
    ),
    gridHost,
  );
}

/**
 * Render the pre-release "Achievements available at release" showcase banner
 * (Hybrid: Variant 2 horizontal layout & fanned B3 deck + Variant 3 copy & 3 feature pillars).
 */
export function renderAchievementsComingSoon() {
  const cs = t.achievements.comingSoon;
  const deck = cs.deck;

  const pillarsEl = h(
    "div",
    { class: "ach-soon-pillars" },
    ...cs.pillars.map((pillar) =>
      h(
        "div",
        { class: `ach-soon-pillar is-${pillar.tone}` },
        h(
          "div",
          { class: "ach-soon-pillar-head" },
          h("span", { class: "ach-soon-pillar-marker", "aria-hidden": "true" }, pillar.marker),
          h("strong", null, pillar.title),
        ),
        h("p", null, pillar.text),
      ),
    ),
  );

  const deckEl = h(
    "div",
    { class: "ach-soon-deck", "aria-hidden": "true" },
    h(
      "div",
      { class: "ach-soon-fan-stage" },
      // Left tilted card (Rare)
      h(
        "div",
        { class: "ach-soon-fan is-left is-rare" },
        h("div", { class: "ach-soon-fan-icon" }, "🎧"),
        h("strong", null, deck.leftTitle),
        h("span", null, deck.leftSub),
      ),
      // Center hero B3 preview card (Legendary)
      h(
        "div",
        { class: "ach-soon-fan is-center is-legendary" },
        h(
          "div",
          { class: "ach-soon-fan-top" },
          h("span", { class: "ach-soon-fan-tag" }, deck.centerTag),
          h("span", { class: "ach-soon-fan-petals num" }, "🌸 +??"),
        ),
        h(
          "div",
          { class: "ach-medal-wrap ach-soon-fan-medal-wrap" },
          h("div", { class: "ach-medal ach-soon-fan-medal" }, h("span", { class: "ach-medal-glyph" }, "🏆")),
          h("span", { class: "ach-tier-badge num" }, "★"),
        ),
        h("strong", null, deck.centerTitle),
        h("span", { class: "ach-soon-fan-sub" }, deck.centerSub),
      ),
      // Right tilted card (Secret)
      h(
        "div",
        { class: "ach-soon-fan is-right is-secret" },
        h("div", { class: "ach-soon-fan-icon" }, icon("lock")),
        h("strong", null, deck.rightTitle),
        h("span", null, deck.rightSub),
      ),
    ),
  );

  return h(
    "section",
    { class: "card ach-soon" },
    h(
      "div",
      { class: "ach-soon-main" },
      h(
        "div",
        { class: "ach-soon-badge" },
        h("span", { "aria-hidden": "true" }, "🌸"),
        h("span", null, cs.badge),
      ),
      h("h2", { class: "ach-soon-title" }, cs.title),
      h("p", { class: "ach-soon-desc" }, cs.description),
      pillarsEl,
    ),
    deckEl,
  );
}
