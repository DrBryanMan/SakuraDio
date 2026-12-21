/** Client-side Canvas PNG Share Card (1200x630) generator for Participant Profiles. */

import { h, icon } from "../core/dom.js";
import { apiUrl, mediaUrl } from "../core/config.js";
import { getBlossomTierMeta } from "../core/store.js";
import {
  formatListenDuration,
  getBannerPresetById,
  parseBannerPosition,
  resolveBannerObjectPosition,
  resolveBannerPresetAssetUrl,
  resolveEffectiveProfileHue,
} from "../core/profile-logic.js";
import { getAppBasePath, getVectorBannerDataUrl } from "./profile-banners.js";
import { openFluentDialog } from "./dialog.js";
import { showToast } from "./toast.js";

function loadImageSafe(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function resolveShareImageSrc(rawUrl, username, kind) {
  if (!rawUrl) return "";
  if (/^https?:\/\//i.test(rawUrl)) {
    try {
      if (new URL(rawUrl).origin === window.location.origin) {
        return rawUrl;
      }
    } catch {}
    if (username) {
      return apiUrl(`/api/users/${encodeURIComponent(username)}/share-image?kind=${encodeURIComponent(kind)}`);
    }
    return rawUrl;
  }
  return mediaUrl(rawUrl);
}

function drawCoverImage(ctx, img, w, h, { xFocus = 0.5, yFocus = 0.45, dx = 0, dy = 0 } = {}) {
  const ir = img.width / img.height;
  const cr = w / h;
  let sx = 0, sy = 0, sw = img.width, sh = img.height;
  if (ir > cr) {
    sw = img.height * cr;
    sx = (img.width - sw) * xFocus;
  } else {
    sh = img.width / cr;
    sy = (img.height - sh) * yFocus;
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, w, h);
}

function truncateText(ctx, text, maxWidth) {
  const s = String(text || "");
  if (ctx.measureText(s).width <= maxWidth) return s;
  let out = s;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

async function renderShareCardCanvas(canvas, profileData) {
  const W = 1200;
  const H = 630;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const user = profileData.user || {};
  const stats = profileData.stats || {};
  const levelInfo = profileData.levelInfo || {};
  const streak = profileData.orderStreak || {};
  const pinned = profileData.pinnedTrack || null;
  const topAnimes = (profileData.topOrderedAnimes || []).slice(0, 3);
  const hue = resolveEffectiveProfileHue(user) ?? 355;
  const accentCss = `hsl(${hue} 78% 66%)`;
  const accentSoft = `hsla(${hue} 78% 66% / 0.22)`;

  // 1. Load background & avatar in parallel (external URLs go through CORS-safe backend proxy)
  let bgSrc = "";
  if (user.cover) {
    bgSrc = resolveShareImageSrc(user.cover, user.username, "cover");
  } else if (user.coverPreset) {
    const preset = getBannerPresetById(user.coverPreset);
    if (preset?.kind === "vector") bgSrc = getVectorBannerDataUrl(preset.id);
    else if (preset?.kind === "image") bgSrc = resolveBannerPresetAssetUrl(preset, getAppBasePath());
  }
  const avSrc = user.avatar ? resolveShareImageSrc(user.avatar, user.username, "avatar") : "";

  const [bgImg, avImg] = await Promise.all([loadImageSafe(bgSrc), loadImageSafe(avSrc)]);
  if (bgImg) {
    const pos = parseBannerPosition(
      resolveBannerObjectPosition({
        cover: user.cover,
        coverPreset: user.coverPreset,
        coverPosition: user.coverPosition,
      }),
    ) || { x: 50, y: 42 };
    drawCoverImage(ctx, bgImg, W, H, { xFocus: pos.x / 100, yFocus: pos.y / 100 });
  } else {
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, `hsl(${hue} 36% 16%)`);
    grad.addColorStop(0.55, `hsl(${(hue + 24) % 360} 32% 13%)`);
    grad.addColorStop(1, "#0d0f17");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  // Dark contrast scrim
  const scrim = ctx.createLinearGradient(0, 0, 0, H);
  scrim.addColorStop(0, "rgba(10, 11, 18, 0.48)");
  scrim.addColorStop(0.45, "rgba(10, 11, 18, 0.72)");
  scrim.addColorStop(1, "rgba(10, 11, 18, 0.94)");
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, W, H);

  // Subtle accent border frame
  drawRoundedRect(ctx, 20, 20, W - 40, H - 40, 24);
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 2. Top Brand Row
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.font = "800 24px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
  ctx.fillText("sakuradio", 56, 74);
  const wBrand = ctx.measureText("sakuradio").width;
  ctx.fillStyle = "#f06fae";
  ctx.fillText(".", 56 + wBrand, 74);

  const rightBadges = [];
  if (stats.rank) rightBadges.push(`#${stats.rank} в рейтингу`);
  if (streak.current > 0) rightBadges.push(`Стрік: ${streak.current} дн.`);
  if (rightBadges.length) {
    ctx.font = "600 20px 'DM Mono', ui-monospace, monospace";
    const badgeStr = rightBadges.join("   ·   ");
    const tw = ctx.measureText(badgeStr).width;
    drawRoundedRect(ctx, W - 56 - tw - 32, 46, tw + 32, 38, 19);
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fill();
    ctx.strokeStyle = accentCss;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(badgeStr, W - 56 - tw - 16, 71);
  }

  // 3. Avatar + Username + Level
  const avX = 122;
  const avY = 205;
  const avR = 64;
  ctx.save();
  ctx.beginPath();
  ctx.arc(avX, avY, avR + 5, 0, Math.PI * 2);
  ctx.fillStyle = accentCss;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(avX, avY, avR, 0, Math.PI * 2);
  ctx.clip();
  if (avImg) {
    drawCoverImage(ctx, avImg, avR * 2, avR * 2, { xFocus: 0.5, yFocus: 0.5, dx: avX - avR, dy: avY - avR });
  } else {
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.fillRect(avX - avR, avY - avR, avR * 2, avR * 2);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 54px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText((user.username || "?").slice(0, 1).toUpperCase(), avX, avY + 2);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }
  ctx.restore();

  const tierMeta = getBlossomTierMeta(user.premiumTier);
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 46px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
  const nameLine = tierMeta ? `${user.username} · ${tierMeta.name}` : user.username || "Учасник";
  ctx.fillText(truncateText(ctx, nameLine, 680), 216, 194);

  // Level + Title
  const lvlText = `LVL ${levelInfo.level || 1} · ${levelInfo.title || "Новачок етеру"}`;
  ctx.fillStyle = accentCss;
  ctx.font = "600 22px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
  ctx.fillText(lvlText, 216, 232);

  if (user.bio) {
    ctx.fillStyle = "rgba(255,255,255,0.82)";
    ctx.font = "400 20px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(truncateText(ctx, user.bio.replace(/\s+/g, " "), 900), 216, 266);
  }

  // 4. Stats Row
  const listenDur = formatListenDuration(stats.totalListenSeconds);
  const statBoxes = [
    { val: String(stats.ordersCount ?? 0), lbl: "Голосів у черзі" },
    { val: String(stats.playedOrdersCount ?? 0), lbl: "Прозвучало в етері" },
    { val: listenDur || String(stats.listensCount ?? 0), lbl: listenDur ? "Час в етері" : "Прослуховувань" },
    { val: String(stats.favoritesCount ?? 0), lbl: "В обраному" },
  ];
  const boxW = 256;
  const boxGap = 21;
  statBoxes.forEach((sb, i) => {
    const bx = 56 + i * (boxW + boxGap);
    const by = 322;
    drawRoundedRect(ctx, bx, by, boxW, 96, 16);
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "700 32px 'DM Mono', ui-monospace, monospace";
    ctx.fillText(truncateText(ctx, sb.val, boxW - 32), bx + 20, by + 48);
    ctx.fillStyle = "rgba(255,255,255,0.68)";
    ctx.font = "500 16px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(sb.lbl, bx + 20, by + 76);
  });

  // 5. Bottom Row: Pinned Track & Top Animes
  drawRoundedRect(ctx, 56, 444, W - 112, 130, 18);
  ctx.fillStyle = "rgba(0,0,0,0.42)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.stroke();

  if (pinned) {
    ctx.fillStyle = accentCss;
    ctx.font = "600 16px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("ТРЕК-ВІЗИТІВКА", 82, 480);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 24px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(truncateText(ctx, `${pinned.title} — ${pinned.artistDisplay || ""}`, 520), 82, 515);
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.font = "400 18px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(truncateText(ctx, pinned.animeTitle || "", 520), 82, 546);
  } else {
    ctx.fillStyle = accentCss;
    ctx.font = "600 16px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("ПРОФІЛЬ СЛУХАЧА", 82, 480);
    ctx.fillStyle = "#ffffff";
    ctx.font = "600 22px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(`sakuradio · /u/${user.username || ""}`, 82, 520);
  }

  if (topAnimes.length) {
    ctx.fillStyle = accentCss;
    ctx.font = "600 16px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("ТОП ТАЙТЛІВ", 650, 480);
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.font = "500 18px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    topAnimes.forEach((an, idx) => {
      ctx.fillText(truncateText(ctx, `${idx + 1}. ${an.animeTitle}`, 465), 650, 510 + idx * 24);
    });
  } else {
    drawRoundedRect(ctx, 650, 476, 460, 62, 14);
    ctx.fillStyle = accentSoft;
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "600 18px 'Sakura Sans', 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("Приєднуйся до етеру аніме-музики", 674, 513);
  }
}

export function openShareCardDialog(profileData) {
  const canvas = h("canvas", { class: "share-card-canvas" });
  const uname = (profileData?.user?.username || "listener").replace(/[^a-zA-Z0-9_\-а-яА-ЯіїєґІЇЄҐ]/g, "_");

  const downloadPng = () => {
    try {
      const a = document.createElement("a");
      a.download = `sakuradio-${uname}.png`;
      a.href = canvas.toDataURL("image/png");
      a.click();
      showToast("Картку збережено у PNG!", "ok");
    } catch {
      showToast("Не вдалося зберегти PNG", "err");
    }
  };

  const copyPng = async () => {
    try {
      if (!navigator.clipboard || typeof ClipboardItem === "undefined") {
        downloadPng();
        return;
      }
      const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      if (!blob) throw new Error("blob failed");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      showToast("Картку скопійовано в буфер обміну!", "ok");
    } catch {
      downloadPng();
    }
  };

  const dlg = openFluentDialog({
    title: "Картка слухача (PNG 1200×630)",
    subtitle: "Готова візитівка профілю для Telegram або Discord",
    body: [h("div", { class: "share-card-preview-wrap" }, canvas)],
    footer: [
      h("button", { type: "button", class: "btn", onclick: () => dlg.close() }, "Закрити"),
      h("button", { type: "button", class: "btn", onclick: copyPng }, icon("copy", "sm"), "Копіювати"),
      h("button", { type: "button", class: "btn accent", onclick: downloadPng }, icon("download", "sm"), "Завантажити PNG"),
    ],
  });

  renderShareCardCanvas(canvas, profileData).catch(() => {});
  return dlg;
}
