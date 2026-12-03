// Cloudflare Worker: step-by-step Rich Message builder bot (Telegram Bot API 10.x, sendRichMessage)
// Webhook mode. State is stored in KV (binding: STATE).
//
// Env:
//   BOT_TOKEN       (secret)  BotFather token
//   OWNER_ID        (secret)  numeric Telegram user id(s); separate several owners with commas (e.g. 111,222,333)
//   WEBHOOK_SECRET  (secret)  random string, only A-Z a-z 0-9 _ -
//   CHANNEL         (var)     default target channel

// ---------------------------------------------------------------- constants

const TAG = { b: "b", i: "i", u: "u", s: "s", x: "tg-spoiler", c: "code", h: "mark", sb: "sub", sp: "sup" };
const FMT_ORDER = ["b", "i", "u", "s", "x", "c", "h", "sb", "sp"];
const FMT_LABEL = { b: "B", i: "I", u: "U", s: "S", x: "Spoiler", c: "Code", h: "Mark", sb: "Sub", sp: "Sup" };

const DEFAULT_OPTS = {
  text: {},
  heading: { level: 2 },
  list: { kind: "bullet" },
  quote: {},
  expand: { open: false },
  table: { header: true, bordered: true, striped: false },
  formula: { block: true },
  media: { kind: "slideshow" },
  raw: {},
  doc: {},
  buttons: {},
  banner: {},
  target: {},
};

const PROMPT = {
  banner: "🖼 Send the banner photo (or an image link).",
  text: "📝 Send the text. Leave a blank line for a new paragraph.",
  heading: "🔠 Send the heading text.",
  list: "📋 Send the list items, one line = one item.\nFor a checked item in a checkbox list, start the line with [x].",
  quote: "💬 Send the quote text.",
  expand: "🔽 Send the TITLE of the expandable. After that you can add text, photos, quotes, lists, etc. inside it.",
  table: "📊 Send the table: one line = one row, separate columns with |.\nBy default the first row is the header.",
  formula: "➗ Send a LaTeX formula, for example:  x^2 + y^2 = z^2",
  media: "🎞 Send photos (several at once is fine) or image links (http...). Then tap ✅ Done.",
  doc: "📎 Send the file (zip, apk, pdf... as a document, not as a photo) or a direct http(s) link to it.",
  raw: "🧩 Send rich HTML (for example <details><summary>..</summary>..</details>).",
  buttons:
    "🔘 How many buttons do you want? Send a number (1 to 20).\n(Or send them all at once: Name | https://link ; Name2 | https://link2, one line = one row)",
  target: "🎯 Send the channel username, for example @toplexyupdates",
  photo: "🖼 Send a photo (or an image link), then tap ✅ Done.",
};

const HELP =
  "Rich post builder.\n\n" +
  "Add blocks one by one from the menu below. After every step you get a preview of the whole message. " +
  "When you are ready, tap 🚀 Send.\n\n" +
  "/new - clear everything, start a new post\n/cancel - cancel the current step\n/menu - show the menu again";

// ---------------------------------------------------------------- html helpers

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s) => esc(s).replace(/"/g, "&quot;");
const linesHtml = (t) =>
  t
    .trim()
    .split("\n")
    .map((l) => esc(l.trim()))
    .join("<br/>");

// Raw HTML mode: wrap plain lines in <p>, leave block tags as they are.
const BLOCK_RE =
  /^<\/?(details|summary|hr|p|h[1-6]|ul|ol|li|table|tr|td|th|blockquote|aside|figure|img|tg-[a-z-]+)\b/i;
export function toHtml(text) {
  const out = [];
  let buf = [];
  const flush = () => {
    if (buf.length) {
      out.push("<p>" + buf.join("<br/>") + "</p>");
      buf = [];
    }
  };
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (!s) flush();
    else if (BLOCK_RE.test(s)) {
      flush();
      out.push(s);
    } else buf.push(s);
  }
  flush();
  return out.join("\n");
}

export function renderText(text, o = {}) {
  return text
    .trim()
    .split(/\n\s*\n/)
    .map(
      (par) =>
        "<p>" +
        par
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .map((line) => {
            let h = esc(line);
            for (const k of FMT_ORDER) if (o[k]) h = `<${TAG[k]}>${h}</${TAG[k]}>`;
            if (o.link) h = `<a href="${escAttr(o.link)}">${h}</a>`;
            return h;
          })
          .join("<br/>") +
        "</p>"
    )
    .join("\n");
}

export function parseItems(text) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/^(?:[-•*]|\d+[.)])?\s*(?:\[([xX ]?)\])?\s*(.*)$/);
      return { text: (m[2] || "").trim(), checked: !!m[1] && /x/i.test(m[1]) };
    })
    .filter((i) => i.text);
}

export function renderList(items, kind) {
  const li = (i) =>
    kind === "check"
      ? `<li><input type="checkbox"${i.checked ? " checked" : ""}/>${esc(i.text)}</li>`
      : `<li>${esc(i.text)}</li>`;
  const tag = kind === "number" ? "ol" : "ul";
  return `<${tag}>${items.map(li).join("")}</${tag}>`;
}

export function parseTable(text) {
  const rows = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      if (l.startsWith("|")) l = l.slice(1);
      if (l.endsWith("|")) l = l.slice(0, -1);
      return l.split("|").map((c) => c.trim());
    });
  return rows.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c))); // remove the markdown separator row
}

export function renderTable(rows, o) {
  const cols = Math.max(...rows.map((r) => r.length));
  const attrs = (o.bordered ? " bordered" : "") + (o.striped ? " striped" : "");
  const body = rows
    .map((r, idx) => {
      const cells = Array.from({ length: cols }, (_, c) => esc(r[c] || ""));
      const tag = o.header && idx === 0 ? "th" : "td";
      return "<tr>" + cells.map((c) => `<${tag}>${c}</${tag}>`).join("") + "</tr>";
    })
    .join("");
  return `<table${attrs}>${body}</table>`;
}

export function parseButtons(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    const row = [];
    for (const part of line.split(";")) {
      const i = part.lastIndexOf("|");
      if (i < 0) continue;
      const name = part.slice(0, i).trim();
      const url = part.slice(i + 1).trim();
      if (name && /^(https?:\/\/|tg:\/\/)/i.test(url)) row.push({ text: name, url });
    }
    if (row.length) rows.push(row);
  }
  return rows;
}

// Possible layouts for N buttons (max 4 per row). All of them for small N, a selection for large N.
export function layoutOptions(n) {
  const comps = [];
  const rec = (rem, cur) => {
    if (!rem) return void comps.push(cur.slice());
    for (let k = 1; k <= Math.min(4, rem); k++) {
      cur.push(k);
      rec(rem - k, cur);
      cur.pop();
    }
  };
  if (n <= 6) rec(n, []);
  if (comps.length && comps.length <= 10) {
    return comps.sort((a, b) => a.length - b.length || a.join().localeCompare(b.join()));
  }
  const set = new Map();
  const add = (a) => set.set(a.join(","), a);
  add(Array(n).fill(1)); // one button per row
  for (const w of [2, 3, 4]) {
    const full = Math.floor(n / w);
    const rem = n % w;
    if (!full) continue;
    const rows = Array(full).fill(w);
    add(rem ? [...rows, rem] : rows);
    if (rem) add([rem, ...rows]);
  }
  const alt = (a, b) => {
    const out = [];
    let s = 0;
    for (let t = 0; s < n; t++) {
      const k = Math.min(t % 2 ? b : a, n - s);
      out.push(k);
      s += k;
    }
    return out;
  };
  add(alt(1, 2));
  add(alt(2, 1));
  add(alt(1, 3));
  add(alt(3, 1));
  return [...set.values()].slice(0, 10);
}

export function layoutGrid(layouts) {
  return layouts
    .map((l, i) => `${i + 1})\n` + l.map((k) => "   " + Array(k).fill("⬜").join(" ")).join("\n"))
    .join("\n\n");
}

// layout [2,1] + buttons -> inline keyboard rows (only buttons that already have both a name and a link)
export function buildRows(layout, btns) {
  const rows = [];
  let k = 0;
  for (const size of layout) {
    const row = [];
    for (let j = 0; j < size; j++) {
      const b = btns[k++];
      if (b && b.url) row.push({ text: b.text, url: b.url });
    }
    if (row.length) rows.push(row);
  }
  return rows;
}

function buttonsBack(p) {
  const d = p.data;
  if (p.ready) {
    p.ready = false;
    p.step = "bname";
    d.i = d.n - 1;
    d.btns.length = d.i;
  } else if (p.step === "blink") {
    p.step = "bname";
  } else if (p.step === "bname") {
    if (d.i > 0) {
      d.i--;
      d.btns.length = d.i;
    } else {
      delete d.layout;
      p.step = (d.layouts || []).length > 1 ? "blayout" : "bcount";
    }
  } else if (p.step === "blayout") {
    p.step = "bcount";
  }
}

function pendingNote(p) {
  if (p.type !== "buttons") return null;
  const d = p.data;
  switch (p.step) {
    case "bcount":
      return PROMPT.buttons;
    case "blayout":
      return "Choose a layout (tap the number below):\n\n" + layoutGrid(d.layouts);
    case "bname":
      return `Button ${d.i + 1}/${d.n}: send the NAME.`;
    case "blink":
      return `Button ${d.i + 1}/${d.n} (${d.btns[d.i].text}): send the LINK (https://...).`;
    default:
      return "All buttons are ready ✅ Check the preview, then tap ✅ Add.";
  }
}

const isUrl = (s) => /^https?:\/\/\S+$/i.test(s);

// pending -> {html, media?, rows?} or null
export function renderPending(p) {
  // buttons: once a layout is chosen, the preview keeps updating with every button
  if (p && p.type === "buttons" && p.data.layout) return { html: "", rows: buildRows(p.data.layout, p.data.btns || []) };
  if (!p || !p.ready) return null;
  const d = p.data;
  const o = p.opts;
  switch (p.type) {
    case "text":
      return { html: renderText(d.text, o) };
    case "heading":
      return { html: o.level ? `<h${o.level}>${esc(d.text)}</h${o.level}>` : `<p>${esc(d.text)}</p>` }; // level 0 = normal text
    case "list":
      return { html: renderList(d.items, o.kind) };
    case "quote":
      return { html: `<blockquote>${linesHtml(d.text)}</blockquote>` };
    case "table":
      return { html: renderTable(d.rows, o) };
    case "formula":
      return {
        html: o.block
          ? `<tg-math-block>${esc(d.tex)}</tg-math-block>`
          : `<p><tg-math>${esc(d.tex)}</tg-math></p>`,
      };
    case "media": {
      const media = [];
      const imgs = d.imgs.map((im) => {
        if (im.url) return `<img src="${escAttr(im.url)}"/>`;
        media.push({ id: im.id, media: { type: "photo", media: im.fid } });
        return `<img src="tg://photo?id=${im.id}"/>`;
      });
      if (o.kind === "photo") return { html: imgs.join("\n"), media }; // separate single photos
      return { html: `<tg-${o.kind}>${imgs.join("")}</tg-${o.kind}>`, media };
    }
    case "doc":
      if (d.url) return { html: `<tg-document src="${escAttr(d.url)}"/>` };
      return { html: `<tg-document src="tg://document?id=${d.id}"/>`, media: [{ id: d.id, media: { type: "document", media: d.fid } }] };
    case "raw":
      return { html: toHtml(d.html) };
    case "buttons":
      return { html: "", rows: d.rows };
    default:
      return null;
  }
}

export const detailsHtml = (c, inner) =>
  `<details${c.open ? " open" : ""}><summary>${esc(c.title)}</summary>${inner.join("\n")}</details>`;

export function compose(st, withPending = true) {
  const parts = [];
  const media = [];
  const rows = [...(st.rows || [])];
  if (st.banner) {
    if (st.banner.fid) {
      parts.push('<img src="tg://photo?id=banner"/>');
      media.push({ id: "banner", media: { type: "photo", media: st.banner.fid } });
    } else parts.push(`<img src="${escAttr(st.banner.url)}"/>`);
  }
  for (const b of st.blocks) {
    parts.push(b.html);
    if (b.media) media.push(...b.media);
  }
  const r = withPending ? renderPending(st.pending) : null;
  if (st.container) {
    const c = st.container;
    const inner = [];
    for (const b of c.blocks) {
      inner.push(b.html);
      if (b.media) media.push(...b.media);
    }
    if (r) {
      if (r.html) inner.push(r.html);
      if (r.media) media.push(...r.media);
    }
    if (!inner.length) inner.push("<p>(empty: add blocks inside)</p>");
    parts.push(detailsHtml(c, inner));
  } else if (r) {
    if (r.html) parts.push(r.html);
    if (r.media) media.push(...r.media);
    if (r.rows) rows.push(...r.rows);
  }
  return { html: parts.join("\n"), media, rows };
}

export function payload(st, withPending = true) {
  const c = compose(st, withPending);
  // placeholder only to show the buttons preview (not part of the final send)
  if (!c.html.trim() && withPending && c.rows.length) c.html = "<p>(buttons preview)</p>";
  if (!c.html.trim()) return null;
  const rich = { html: c.html };
  if (c.media.length) rich.media = c.media;
  const p = { rich_message: rich };
  if (c.rows.length) p.reply_markup = { inline_keyboard: c.rows };
  return p;
      }
// ---------------------------------------------------------------- keyboards

const btn = (text, data) => ({ text, callback_data: data });
const tick = (on, t) => (on ? "✅ " : "") + t;

const mainKb = (st) => [
  [btn("🖼 Photo/Banner", "m:banner"), btn("📝 Text", "m:text")],
  [btn("📋 List", "m:list"), btn("💬 Quote", "m:quote")],
  [btn("🔽 Expandable", "m:expand"), btn("📊 Table", "m:table")],
  [btn("➗ Formula", "m:formula"), btn("🎞 Slideshow/Collage", "m:media")],
  [btn("🔠 Heading", "m:heading"), btn("➖ Divider", "m:divider"), btn("🧩 Raw HTML", "m:raw")],
  [btn("📎 Document/File", "m:doc")],
  [btn("🔘 Buttons", "m:buttons"), btn("🎯 Target", "m:target")],
  [btn("🧱 Edit blocks", "b:list"), btn("📜 History", "h:list")],
  ...(st && st.editing ? [[btn("❌ Stop editing", "h:x")]] : []),
  ...(st && st.blocks.length && st.blocks[st.blocks.length - 1].c
    ? [[btn("🔽 Add more to the last expandable", "c:reopen")]]
    : []),
  [btn("↩️ Undo", "u"), btn("🗑 Clear", "clr"), btn(st && st.editing ? "✏️ Update" : "🚀 Send", "send")],
];

// This menu is shown while an expandable is open: blocks go inside it
const containerKb = (st) => [
  [btn("📝 Text", "m:text"), btn("📋 List", "m:list")],
  [btn("💬 Quote", "m:quote"), btn("📊 Table", "m:table")],
  [btn("➗ Formula", "m:formula"), btn("🖼 Photo", "m:photo")],
  [btn("🎞 Slideshow/Collage", "m:media"), btn("🔠 Heading", "m:heading")],
  [btn("➖ Divider", "m:divider"), btn("🧩 Raw HTML", "m:raw")],
  [btn("📎 Document/File", "m:doc")],
  [btn(tick(st.container.open, "Open"), "c:open"), btn("⬅️ Back to main message", "c:close")],
  [btn("↩️ Undo", "u"), btn("🗑 Discard", "c:drop")],
];

function pendingKb(p) {
  const o = p.opts;
  const cancel = btn("❌ Cancel", "no");
  if (p.type === "buttons" && !p.ready) {
    if (p.step === "blayout") {
      const nums = p.data.layouts.map((_, i) => btn(String(i + 1), "bl:" + i));
      const out = [];
      for (let i = 0; i < nums.length; i += 5) out.push(nums.slice(i, i + 5));
      out.push([btn("↩️ Back", "bb"), cancel]);
      return out;
    }
    if (p.step === "bname" || p.step === "blink") return [[btn("↩️ Back", "bb"), cancel]];
    return [[cancel]];
  }
  if (!p.ready) {
    const r = [];
    if (p.type === "media" && p.step === "collect") r.push(btn("✅ Done", "done"));
    r.push(cancel);
    return [r];
  }
  if (p.step === "link") return [[btn("↩️ Skip link", "o:l"), cancel]];
  const rows = [];
  if (p.type === "text") {
    for (let i = 0; i < FMT_ORDER.length; i += 3)
      rows.push(FMT_ORDER.slice(i, i + 3).map((k) => btn(tick(o[k], FMT_LABEL[k]), "o:" + k)));
    rows.push([btn(tick(!!o.link, "🔗 Link"), "o:l")]);
  } else if (p.type === "list") {
    rows.push([
      btn(tick(o.kind === "check", "☑ Checkbox"), "o:k:check"),
      btn(tick(o.kind === "bullet", "• Bullet"), "o:k:bullet"),
      btn(tick(o.kind === "number", "1. Number"), "o:k:number"),
    ]);
  } else if (p.type === "table") {
    rows.push([
      btn(tick(o.header, "Header"), "o:header"),
      btn(tick(o.bordered, "Border"), "o:bordered"),
      btn(tick(o.striped, "Striped"), "o:striped"),
    ]);
  } else if (p.type === "formula") {
    rows.push([btn(tick(o.block, "Block"), "o:k:block"), btn(tick(!o.block, "Inline"), "o:k:inline")]);
  } else if (p.type === "media") {
    rows.push([
      btn(tick(o.kind === "photo", "Photo"), "o:k:photo"),
      btn(tick(o.kind === "slideshow", "Slideshow"), "o:k:slideshow"),
      btn(tick(o.kind === "collage", "Collage"), "o:k:collage"),
    ]);
  } else if (p.type === "heading") {
    const lv = (n) => btn(tick(o.level === n, n ? "H" + n : "Normal"), "o:k:" + n);
    rows.push([lv(0), lv(1), lv(2), lv(3)]);
    rows.push([lv(4), lv(5), lv(6)]);
  } else if (p.type === "expand") {
    rows.push([btn(tick(o.open, "Show expanded (open)"), "o:open")]);
  }
  if (p.type === "buttons") rows.push([btn("↩️ Redo last button", "bb")]);
  rows.push([btn("✅ Add", "ok"), cancel]);
  return rows;
}

// ---------------------------------------------------------------- telegram + state

async function tg(env, method, params) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, description: String(e) };
  }
}

const channel = (env) => env.CHANNEL || "@toplexyupdates";

const freshState = (target = null) => ({
  v: 2,
  banner: null,
  blocks: [],
  rows: [],
  pending: null,
  target,
  ui: [],
  n: 1,
  confirm: false,
  container: null,
  editing: null,
});

async function getState(env) {
  const raw = await env.STATE.get("state");
  if (!raw) return freshState();
  try {
    const s = JSON.parse(raw);
    return s.v === 2 ? s : freshState();
  } catch {
    return freshState();
  }
}
const setState = (env, s) => env.STATE.put("state", JSON.stringify(s), { expirationTtl: 86400 });

// slideshow photos go into separate keys so that updates arriving together (albums) do not overwrite each other
const mediaKey = (msgId, idx = 0) => `p:${String(msgId).padStart(12, "0")}-${idx}`;
async function takeMedia(env) {
  const out = [];
  const l = await env.STATE.list({ prefix: "p:" });
  const names = l.keys.map((k) => k.name).sort();
  for (const name of names) {
    const v = await env.STATE.get(name);
    if (v) out.push(JSON.parse(v));
    await env.STATE.delete(name);
  }
  return out;
}
async function dropMedia(env) {
  await takeMedia(env);
}

// ---------------------------------------------------------------- history (sent messages + edit)

const HIST_MAX = 100;
async function getHist(env) {
  try {
    const raw = await env.STATE.get("history");
    if (raw) return JSON.parse(raw);
  } catch {}
  return { seq: 0, counts: {}, items: [] };
}
const stripTags = (h) =>
  String(h || "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const snapOf = (st) => JSON.parse(JSON.stringify({ banner: st.banner, blocks: st.blocks, rows: st.rows }));
const previewOf = (st) => {
  const t = stripTags((st.blocks.find((b) => b.html) || {}).html || "");
  return (t || (st.banner ? "🖼 Photo" : "(empty)")).slice(0, 40);
};
const fmtTime = (ts) =>
  new Date(ts).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

async function recordSent(env, st, res, target) {
  const chat = res.chat || {};
  const cid = String(chat.id ?? target);
  const name = chat.title || (chat.username ? "@" + chat.username : String(target));
  const h = await getHist(env);
  h.seq += 1;
  h.counts[cid] = { name, count: ((h.counts[cid] || {}).count || 0) + 1 };
  h.items.unshift({ id: h.seq, chat_id: cid, message_id: res.message_id, name, ts: Date.now(), preview: previewOf(st), snap: snapOf(st) });
  h.items = h.items.slice(0, HIST_MAX);
  await env.STATE.put("history", JSON.stringify(h));
}
async function recordEdited(env, id, st) {
  const h = await getHist(env);
  const it = h.items.find((x) => x.id === id);
  if (it) {
    it.snap = snapOf(st);
    it.preview = previewOf(st);
    it.edited = Date.now();
    await env.STATE.put("history", JSON.stringify(h));
  }
}

// plain screen (no preview): replaces the old UI messages
async function screen(env, chat, st, text, kb, previewPl) {
  for (const id of st.ui || []) await tg(env, "deleteMessage", { chat_id: chat, message_id: id });
  st.ui = [];
  if (previewPl) {
    const r = await tg(env, "sendRichMessage", { chat_id: chat, ...previewPl });
    if (r.ok && r.result?.message_id) st.ui.push(r.result.message_id);
  }
  const m = await tg(env, "sendMessage", { chat_id: chat, text, reply_markup: { inline_keyboard: kb } });
  if (m.result?.message_id) st.ui.push(m.result.message_id);
  await setState(env, st);
}

async function onHistory(env, chat, st, parts) {
  const [, v, a, b] = parts;
  const h = await getHist(env);
  const back = [btn("⬅️ Back to builder", "h:back")];
  if (v === "x") {
    const f = freshState(st.target);
    f.ui = st.ui;
    return render(env, chat, f, "Stopped editing. Draft cleared.");
  }
  if (v === "back") return render(env, chat, st, "Back to the builder.");
  if (v === "list") {
    const ids = Object.keys(h.counts);
    const total = ids.reduce((n, i) => n + h.counts[i].count, 0);
    if (!ids.length)
      return screen(env, chat, st, "📜 History is empty. Messages sent from now on will be tracked here.", [back]);
    const kb = ids.map((i) => [btn(`${h.counts[i].name} — ${h.counts[i].count} msg`, `h:c:${i}:0`)]);
    kb.push(back);
    return screen(env, chat, st, `📜 History\nTotal messages sent: ${total}\n\nPick a chat/channel:`, kb);
  }
  if (v === "c") {
    const page = Number(b) || 0;
    const info = h.counts[a];
    const items = h.items.filter((x) => x.chat_id === a);
    const PS = 5;
    const slice = items.slice(page * PS, page * PS + PS);
    const kb = slice.map((x) => [btn(`#${x.id} • ${fmtTime(x.ts)} • ${x.preview}`, `h:m:${x.id}`)]);
    const nav = [];
    if (page > 0) nav.push(btn("◀️ Prev", `h:c:${a}:${page - 1}`));
    if ((page + 1) * PS < items.length) nav.push(btn("Next ▶️", `h:c:${a}:${page + 1}`));
    if (nav.length) kb.push(nav);
    kb.push([btn("⬅️ Chats", "h:list")]);
    return screen(
      env,
      chat,
      st,
      `📜 ${info ? info.name : a}\nTotal sent: ${info ? info.count : 0}\n(Last ${HIST_MAX} messages are kept for editing; showing ${items.length}.)\n\nTap a message to open it:`,
      kb
    );
  }
  if (v === "m") {
    const it = h.items.find((x) => x.id === Number(a));
    if (!it) return screen(env, chat, st, "That message is no longer in history.", [[btn("⬅️ Chats", "h:list")]]);
    const tmp = { ...freshState(), ...it.snap };
    return screen(
      env,
      chat,
      st,
      `Message #${it.id} in ${it.name}\nSent: ${fmtTime(it.ts)}${it.edited ? `\nEdited: ${fmtTime(it.edited)}` : ""}`,
      [[btn("✏️ Edit this message", `h:e:${it.id}`)], [btn("⬅️ Back", `h:c:${it.chat_id}:0`)]],
      payload(tmp, false)
    );
  }
  if (v === "e") {
    const it = h.items.find((x) => x.id === Number(a));
    if (!it) return screen(env, chat, st, "That message is no longer in history.", [[btn("⬅️ Chats", "h:list")]]);
    await dropMedia(env);
    const f = freshState(st.target);
    Object.assign(f, JSON.parse(JSON.stringify(it.snap)));
    f.ui = st.ui;
    f.editing = { id: it.id, chat_id: it.chat_id, message_id: it.message_id, name: it.name };
    return render(env, chat, f, `✏️ Editing message #${it.id}. Change blocks with the menu (Undo/Clear work too), then tap ✏️ Update.`);
  }
}

// ---------------------------------------------------------------- edit existing blocks

const REPLACEABLE = ["doc", "text", "quote", "list", "table", "formula", "heading", "raw"];
async function onBlocks(env, chat, st, parts) {
  const [, v, a] = parts;
  const i = Number(a);
  if (st.container || st.pending)
    return render(env, chat, st, "First finish the current step (✅ Add / ❌ Cancel) or go back to the main message.");
  const back = [btn("⬅️ Back to builder", "h:back")];
  if (v === "list") {
    if (!st.blocks.length) return screen(env, chat, st, "No blocks yet. Add something first.", [back]);
    const kb = st.blocks.map((b, n) => [btn(`${n + 1}. ${b.t} • ${(stripTags(b.html) || "—").slice(0, 30)}`, `b:s:${n}`)]);
    kb.push(back);
    return screen(env, chat, st, "🧱 Pick a block to edit, move or delete:", kb);
  }
  const b = st.blocks[i];
  if (!b) return screen(env, chat, st, "That block no longer exists.", [back]);
  if (v === "s") {
    const kb = [];
    if (b.t !== "divider") kb.push([btn("✏️ Edit HTML (change text in place)", `b:e:${i}`)]);
    if (REPLACEABLE.includes(b.t)) kb.push([btn("🔁 Replace with new content", `b:r:${i}`)]);
    kb.push([btn("⬆️ Move up", `b:u:${i}`), btn("⬇️ Move down", `b:d:${i}`)]);
    kb.push([btn("🗑 Delete", `b:x:${i}`)], [btn("⬅️ Blocks", "b:list")]);
    return screen(env, chat, st, `Block ${i + 1} (${b.t})`, kb, payload({ ...freshState(), blocks: [b] }, false));
  }
  if (v === "e") {
    await tg(env, "sendMessage", { chat_id: chat, text: b.html });
    return apply(env, chat, st, (s) => {
      startPending(s, "raw");
      s.pending.at = i;
      s.pending.keepMedia = true;
    }, "✏️ The current HTML of the block is sent above. Copy it, change what you need and send it back.");
  }
  if (v === "r") {
    return apply(env, chat, st, (s) => {
      startPending(s, b.t);
      s.pending.at = i;
    }, PROMPT[b.t]);
  }
  if (v === "u" || v === "d") {
    const j = v === "u" ? i - 1 : i + 1;
    if (j < 0 || j >= st.blocks.length) return render(env, chat, st, "Can't move it further.");
    return apply(env, chat, st, (s) => {
      [s.blocks[i], s.blocks[j]] = [s.blocks[j], s.blocks[i]];
    }, `Moved to position ${j + 1} ✅`);
  }
  if (v === "x") {
    return apply(env, chat, st, (s) => {
      s.blocks.splice(i, 1);
    }, `Block ${i + 1} deleted ✅`);
  }
}

// ---------------------------------------------------------------- render (preview + menu)

function statusLine(env, st) {
  return (
    `Blocks: ${st.blocks.length} • Banner: ${st.banner ? "✅" : "—"} • Button rows: ${st.rows.length}\n` +
    `Target: ${st.target || channel(env)}` +
    (st.editing ? `\n✏️ Editing message #${st.editing.id} (${st.editing.name})` : "") +
    (st.container ? `\n🔽 Expandable "${st.container.title}": ${st.container.blocks.length} block(s) inside` : "")
  );
}

// Sends the preview + menu. If Telegram rejects the preview, returns the error text (and does not send the menu).
async function render(env, chat, st, note) {
  for (const id of st.ui || []) await tg(env, "deleteMessage", { chat_id: chat, message_id: id });
  st.ui = [];

  const pl = payload(st, true);
  if (pl) {
    const r = await tg(env, "sendRichMessage", { chat_id: chat, ...pl });
    if (!r.ok) return r.description || "unknown error";
    if (r.result?.message_id) st.ui.push(r.result.message_id);
  }

  let kb;
  if (st.confirm)
    kb = st.editing
      ? [[btn("✅ Update message", "yes")], [btn("📤 Send as new post", "ynew")], [btn("↩️ Back", "back")]]
      : [[btn("✅ Yes, send", "yes"), btn("↩️ Back", "back")]];
  else if (st.pending) kb = pendingKb(st.pending);
  else if (st.container) kb = containerKb(st);
  else kb = mainKb(st);

  const idle = st.container
    ? "Add blocks inside the expandable. To go back to the main message, tap ⬅️ Back to main message."
    : pl
      ? "Choose the next block from the menu."
      : HELP;
  const auto = st.pending ? pendingNote(st.pending) : null; // next question of the buttons flow
  const head = st.confirm
    ? st.editing
      ? `Update message #${st.editing.id} in ${st.editing.name}?`
      : `Send to ${st.target || channel(env)}?`
    : note || auto || idle;
  const m = await tg(env, "sendMessage", {
    chat_id: chat,
    text: `${head}\n\n${statusLine(env, st)}`,
    reply_markup: { inline_keyboard: kb },
  });
  if (m.result?.message_id) st.ui.push(m.result.message_id);
  await setState(env, st);
  return null;
}

// Change the state and send the preview; if Telegram rejects it, undo the change.
async function apply(env, chat, st, mutate, note) {
  const snap = JSON.stringify(st);
  mutate(st);
  const err = await render(env, chat, st, note);
  if (err) {
    const back = JSON.parse(snap);
    await render(env, chat, back, `❌ Telegram rejected the preview:\n${err}\n\n(Change undone.)`);
  }
}

// ---------------------------------------------------------------- pending flow

function startPending(st, type) {
  const real = type === "photo" ? "media" : type; // "photo" = media block, kind photo
  st.pending = {
    type: real,
    step: real === "expand" ? "title" : real === "buttons" ? "bcount" : "collect",
    ready: false,
    data: {},
    opts: { ...DEFAULT_OPTS[real], ...(type === "photo" ? { kind: "photo" } : {}) },
  };
  st.confirm = false;
}

// Consume the user's text in the current step. Returns an error text (or null).
function consumeText(st, text) {
  const p = st.pending;
  const d = p.data;

  if (p.step === "link") {
    if (!/^(https?:\/\/|tg:\/\/|mailto:)\S+$/i.test(text)) return "Invalid link. Send a link starting with https://...";
    p.opts.link = text;
    p.step = "ready";
    return null;
  }
  if (p.type === "expand") {
    const title = text.split("\n")[0].trim();
    if (!title) return "Title is empty.";
    st.container = { title, open: false, blocks: [] }; // blocks will now go inside
    st.pending = null;
    return null;
  }

  switch (p.type) {
    case "text":
    case "quote":
      d.text = text;
      break;
    case "heading":
      d.text = text.split("\n")[0].trim();
      break;
    case "list": {
      const items = parseItems(text);
      if (!items.length) return "No items found. Write one item per line.";
      d.items = items;
      break;
    }
    case "table": {
      const rows = parseTable(text);
      if (!rows.length) return "Table is empty.";
      if (Math.max(...rows.map((r) => r.length)) > 20) return "A table can have at most 20 columns.";
      d.rows = rows;
      break;
    }
    case "formula":
      d.tex = text;
      break;
    case "raw":
      d.html = text;
      break;
    case "buttons": {
      if (p.step === "bcount") {
        if (text.includes("|")) {
          // quick format: Name | link ; Name2 | link2 (one line = one row)
          const rows = parseButtons(text);
          if (!rows.length) return "Invalid format. Write it like this:\nName | https://link ; Name2 | https://link2";
          d.layout = rows.map((r) => r.length);
          d.layouts = [d.layout];
          d.btns = rows.flat();
          d.n = d.btns.length;
          d.i = d.n;
          p.ready = true;
          p.step = "ready";
          return null;
        }
        const n = parseInt(text, 10);
        if (!/^\d+$/.test(text) || n < 1 || n > 20)
          return "Send a number between 1 and 20 (or directly: Name | https://link ; Name2 | https://link2).";
        d.n = n;
        d.layouts = layoutOptions(n);
        d.btns = [];
        d.i = 0;
        if (d.layouts.length === 1) {
          d.layout = d.layouts[0];
          p.step = "bname";
        } else p.step = "blayout";
        return null;
      }
      if (p.step === "blayout") return "Tap one of the numbered buttons below to choose a layout.";
      if (p.step === "bname") {
        const name = text.split("\n")[0].trim();
        if (!name || name.length > 64) return "The name must be 1 to 64 characters long.";
        d.btns[d.i] = { text: name };
        p.step = "blink";
        return null;
      }
      if (p.step === "blink") {
        if (!/^(https?:\/\/|tg:\/\/)\S+$/i.test(text)) return "Invalid link. Send a link starting with https://...";
        d.btns[d.i].url = text;
        d.i++;
        if (d.i >= d.n) {
          p.ready = true;
          p.step = "ready";
        } else p.step = "bname";
        return null;
      }
      return null;
    }
    case "target":
      if (!/^@[A-Za-z0-9_]{4,}$/.test(text) && !/^-?\d{5,}$/.test(text)) return "Send it like this: @channelusername";
      st.target = text;
      st.pending = null;
      return null;
    case "banner":
      if (!isUrl(text)) return "Send a photo or an https://... image link.";
      st.banner = { url: text };
      st.pending = null;
      return null;
    default:
      return "This step does not accept text.";
  }
  p.ready = true;
  p.step = "ready";
  return null;
}

function toggleOpt(st, key, val) {
  const p = st.pending;
  if (!p || !p.ready) return;
  const o = p.opts;
  if (key === "l") {
    if (p.step === "link") p.step = "ready";
    else if (o.link) delete o.link;
    else p.step = "link";
    return;
  }
  if (key === "k") {
    if (p.type === "list") o.kind = val;
    else if (p.type === "formula") o.block = val === "block";
    else if (p.type === "media") o.kind = val;
    else if (p.type === "heading") o.level = Number(val);
    return;
  }
  o[key] = !o[key];
}

const LINK_PROMPT = "🔗 Send the link (https://...). It will be applied to the whole text.";
// ---------------------------------------------------------------- handlers

// OWNER_ID can hold one id or several ids separated by commas (e.g. "111,222,333")
const isOwner = (env, id) =>
  String(env.OWNER_ID || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(String(id));

// ---------------------------------------------------------------- reddit watcher (link-only, cron)
// Cron runs hourly; each watch has its own interval (hours). Only title + link are posted (no media re-upload).

const RUA = { "User-Agent": "Mozilla/5.0 (compatible; toplexy-rich-bot/1.0)", Accept: "application/json, application/rss+xml, */*" };
const decodeXml = (t) =>
  String(t || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

// returns {posts:[{id,title,url,author,flair,nsfw}], via} or {error}
async function fetchReddit(sub) {
  const errs = [];
  const tries = [
    ["json", `https://www.reddit.com/r/${sub}/new.json?limit=25&raw_json=1`],
    ["old-json", `https://old.reddit.com/r/${sub}/new.json?limit=25&raw_json=1`],
    ["rss", `https://www.reddit.com/r/${sub}/new.rss?limit=25`],
    ["rss2", `https://old.reddit.com/r/${sub}/new/.rss?limit=25`],
  ];
  for (const [via, url] of tries) {
    try {
      const r = await fetch(url, { headers: RUA });
      if (!r.ok) {
        errs.push(`${via}: HTTP ${r.status}`);
        continue;
      }
      const body = await r.text();
      if (!via.startsWith("rss")) {
        const j = JSON.parse(body);
        const posts = (j.data?.children || []).map((c) => c.data).filter(Boolean).map((d) => ({
          id: d.name || "t3_" + d.id,
          title: d.title || "",
          url: "https://www.reddit.com" + d.permalink,
          author: d.author || "",
          flair: d.link_flair_text || "",
          nsfw: !!d.over_18,
          body: d.selftext || "",
          image: d.post_hint === "image" && /^https:\/\/(i\.redd\.it|preview\.redd\.it|i\.imgur\.com)\//i.test(d.url || "") ? d.url : "",
        }));
        return { posts, via };
      }
      const posts = [...body.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => {
        const e = m[1];
        const g = (re) => (e.match(re) || [])[1] || "";
        return {
          id: decodeXml(g(/<id>([\s\S]*?)<\/id>/)),
          title: decodeXml(g(/<title>([\s\S]*?)<\/title>/)),
          url: decodeXml(g(/<link[^>]*href="([^"]+)"/)),
          author: decodeXml(g(/<author>\s*<name>([\s\S]*?)<\/name>/)).replace(/^\/u\//, ""),
          flair: "",
          nsfw: false,
        };
      });
      if (posts.length) return { posts, via };
      errs.push("rss: no entries");
    } catch (e) {
      errs.push(`${via}: ${String(e).slice(0, 80)}`);
    }
  }
  return { error: errs.join(" | ") };
}

async function getReddit(env) {
  try {
    const raw = await env.STATE.get("reddit");
    if (raw) return JSON.parse(raw);
  } catch {}
  return { watches: [] };
}
const putReddit = (env, r) => env.STATE.put("reddit", JSON.stringify(r));

// Text of the post is included so there is no need to open Reddit. Images only if the watch has media on.
function redditMsg(post, withImage) {
  const meta = [post.author ? "u/" + post.author : "", post.flair].filter(Boolean).join(" • ");
  const head = `<b>${esc(post.title)}</b>` + (meta ? `\n${esc(meta)}` : "");
  const markup = { inline_keyboard: [[{ text: "Open on Reddit", url: post.url }]] };
  const body = (post.body || "").trim();
  if (withImage && post.image) {
    const room = 1000 - head.length - 20;
    const b = body.length > room ? body.slice(0, Math.max(room - 1, 0)) + "…" : body;
    return { photo: post.image, caption: head + (b ? "\n\n" + esc(b) : ""), parse_mode: "HTML", reply_markup: markup };
  }
  const b = body.length > 3300 ? body.slice(0, 3300) + "…" : body;
  const quoted = b ? (b.length > 500 ? `<blockquote expandable>${esc(b)}</blockquote>` : esc(b)) : "";
  return {
    text: head + (quoted ? "\n\n" + quoted : ""),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: markup,
  };
}

// Checks one watch. force = ignore interval. Returns a status line.
async function runWatch(env, w, force, provided) {
  const now = Date.now();
  if (!force && w.last && now - w.last < (w.every || 3) * 3600e3 - 5 * 60e3) return null;
  const res = provided ? { posts: provided, via: "actions" } : await fetchReddit(w.sub);
  w.last = now;
  if (provided) w.ingest = now;
  if (res.error) {
    const msg = `r/${w.sub}: could not read Reddit (${res.error})`;
    w.err = msg;
    return msg;
  }
  w.err = null;
  const seen = new Set(w.seen || []);
  const fresh = res.posts.filter((p) => !seen.has(p.id));
  let toSend;
  if (!w.init) {
    // first run: remember everything, send only the newest one as a sample
    w.init = true;
    toSend = fresh.slice(0, 1);
  } else {
    toSend = fresh.filter((p) => !(w.skipNsfw !== false && p.nsfw)).slice(0, 10).reverse(); // oldest first
  }
  let sent = 0;
  let sendErr = null;
  for (const p of toSend) {
    const to = { chat_id: w.chat_id, ...(w.thread_id ? { message_thread_id: w.thread_id } : {}) };
    const m = redditMsg(p, !!w.media);
    let r = await tg(env, m.photo ? "sendPhoto" : "sendMessage", { ...to, ...m });
    if (!r.ok && m.photo) r = await tg(env, "sendMessage", { ...to, ...redditMsg(p, false) }); // image rejected: send text only
    if (r.ok) sent++;
    else {
      sendErr = r.description || "send failed";
      break;
    }
  }
  if (sendErr) return `r/${w.sub}: sending failed: ${sendErr}`; // seen not updated, will retry next time
  for (const p of res.posts) seen.add(p.id);
  w.seen = [...seen].slice(-150);
  return `r/${w.sub}: ${res.posts.length} posts read (${res.via}), ${sent} sent`;
}

async function runReddit(env, force = false, only = null, provided = null) {
  const r = await getReddit(env);
  const out = [];
  for (const w of r.watches) {
    if (only && w.sub.toLowerCase() !== only.toLowerCase()) continue;
    if (provided && !provided[w.sub.toLowerCase()]) continue;
    const prevErr = w.err;
    // GitHub Actions feeds this watch (Reddit blocks Cloudflare): skip direct fetching while that is fresh
    if (!provided && !force && w.ingest && Date.now() - w.ingest < 6 * 3600e3) continue;
    const line = await runWatch(env, w, force || !!provided, provided ? provided[w.sub.toLowerCase()] : undefined);
    if (line) out.push(line);
    // tell the owner about a new failure (once, not every hour)
    if (!force && w.err && w.err !== prevErr) {
      const owner = String(env.OWNER_ID || "").split(",")[0].trim();
      if (owner) await tg(env, "sendMessage", { chat_id: owner, text: "⚠️ " + w.err });
    }
  }
  await putReddit(env, r);
  return out;
}

// Owner commands; works from any chat (run /redditset inside the topic). Returns true if handled.
async function redditCommand(env, msg, cmdText) {
  const [cmd0, ...args] = cmdText.split(/\s+/);
  const cmd = cmd0.split("@")[0].toLowerCase();
  if (!["/redditset", "/redditlist", "/redditdel", "/redditnow", "/redditmedia"].includes(cmd)) return false;
  const chat = msg.chat.id;
  const thread = msg.message_thread_id;
  const reply = (text) =>
    tg(env, "sendMessage", { chat_id: chat, text, ...(thread ? { message_thread_id: thread } : {}) });
  const r = await getReddit(env);
  const clean = (x) => String(x || "").replace(/^https?:\/\/(www\.)?reddit\.com\/r\//i, "").replace(/^\/?r\//i, "").replace(/[/?#].*$/, "");

  if (cmd === "/redditset") {
    const sub = clean(args[0]);
    if (!/^\w{2,30}$/.test(sub)) {
      await reply("Usage (send it INSIDE the topic where posts should go):\n/redditset MandirGang [hours]\nExample: /redditset MandirGang 3");
      return true;
    }
    const every = Math.min(Math.max(Number(args[1]) || 3, 1), 48);
    r.watches = r.watches.filter((w) => w.sub.toLowerCase() !== sub.toLowerCase());
    r.watches.push({ sub, chat_id: chat, thread_id: thread || null, every, seen: [], init: false, skipNsfw: true });
    await putReddit(env, r);
    await reply(
      `✅ Watching r/${sub} every ${every}h.\nPosts go to this ${thread ? "topic" : "chat"} (title + post text + link, NSFW skipped, no images).\nTesting now…`
    );
    const out = await runReddit(env, true, sub);
    await reply(out.join("\n") || "Done.");
    return true;
  }
  if (cmd === "/redditmedia") {
    const sub = clean(args[0]).toLowerCase();
    const w = r.watches.find((x) => x.sub.toLowerCase() === sub);
    const on = (args[1] || "").toLowerCase();
    if (!w || !["on", "off"].includes(on)) {
      await reply("Usage: /redditmedia MandirGang on|off\n(on = image posts are sent as photos. Off by default: copyright risk.)");
      return true;
    }
    w.media = on === "on";
    await putReddit(env, r);
    await reply(`Images for r/${w.sub}: ${on}.`);
    return true;
  }
  if (cmd === "/redditlist") {
    await reply(
      r.watches.length
        ? r.watches.map((w) => `r/${w.sub} • every ${w.every}h • chat ${w.chat_id}${w.thread_id ? " topic " + w.thread_id : ""}${w.media ? " • images on" : ""}${w.err ? "\n  ⚠️ " + w.err : ""}`).join("\n")
        : "No subreddit is being watched. Use /redditset in a topic."
    );
    return true;
  }
  if (cmd === "/redditdel") {
    const sub = clean(args[0]).toLowerCase();
    const n = r.watches.length;
    r.watches = r.watches.filter((w) => w.sub.toLowerCase() !== sub);
    await putReddit(env, r);
    await reply(r.watches.length < n ? `Removed r/${sub}.` : "Usage: /redditdel MandirGang");
    return true;
  }
  // /redditnow
  const out = await runReddit(env, true);
  await reply(out.join("\n") || "Nothing is being watched.");
  return true;
}

async function onMessage(env, msg) {
  if (!isOwner(env, msg.from?.id)) return; // private bot
  if (msg.text && msg.text.startsWith("/") && (await redditCommand(env, msg, msg.text.trim()))) return;
  if (msg.chat.type !== "private") return; // builder works only in private chat
  const chat = msg.chat.id;
  const text = (msg.text || "").trim();
  const caption = (msg.caption || "").trim();
  const st = await getState(env);
  const p = st.pending;

  // commands
  if (text.startsWith("/")) {
    const cmd = text.split(/\s+/)[0].split("@")[0].toLowerCase();
    if (cmd === "/new") {
      await dropMedia(env);
      const f = freshState(st.target);
      f.ui = st.ui;
      return void (await render(env, chat, f, "New post started. Choose a block from the menu."));
    }
    if (cmd === "/cancel") {
      await dropMedia(env);
      st.pending = null;
      st.confirm = false;
      return void (await render(env, chat, st, "Step cancelled."));
    }
    return void (await render(env, chat, st, cmd === "/start" ? HELP : undefined));
  }

  // photo
  if (msg.photo) {
    const fid = msg.photo[msg.photo.length - 1].file_id;
    if (p && p.type === "media" && p.step === "collect") {
      await env.STATE.put(mediaKey(msg.message_id), JSON.stringify({ fid }), { expirationTtl: 3600 });
      return; // the preview will appear when "Done" is tapped
    }
    if (st.container)
      return void (await render(env, chat, st, "To add a photo inside the expandable, first tap 🖼 Photo or 🎞 Slideshow."));
    // a photo anywhere else = banner; if it has a caption, the caption becomes a text block
    return void (await apply(
      env,
      chat,
      st,
      (s) => {
        s.banner = { fid };
        if (s.pending && s.pending.type === "banner") s.pending = null;
        if (caption) s.blocks.push({ t: "text", html: renderText(caption) });
      },
      caption ? "Banner set, the caption became a text block." : "Banner set ✅"
    ));
  }

  // document / zip file
  if (msg.document) {
    if (!(p && p.type === "doc" && p.step === "collect"))
      return void (await render(env, chat, st, "To add a file, first tap 📎 Document/File in the menu, then send it."));
    return void (await apply(
      env,
      chat,
      st,
      (s) => {
        s.pending.data = { fid: msg.document.file_id, name: msg.document.file_name || "file", id: "d" + s.n++ };
        s.pending.ready = true;
        s.pending.step = "ready";
      },
      `📎 File received: ${msg.document.file_name || "file"}. Tap ✅ Add.`
    ));
  }

  if (!text) return;

  // document by link
  if (p && p.type === "doc" && p.step === "collect") {
    if (!isUrl(text.split("\n")[0].trim())) return void (await render(env, chat, st, "Send the file itself, or a direct http(s) link."));
    return void (await apply(
      env,
      chat,
      st,
      (s) => {
        s.pending.data = { url: text.split("\n")[0].trim() };
        s.pending.ready = true;
        s.pending.step = "ready";
      },
      "📎 Link received. Tap ✅ Add."
    ));
  }

  // slideshow: collect image links
  if (p && p.type === "media" && p.step === "collect") {
    const urls = text.split("\n").map((l) => l.trim()).filter(isUrl);
    if (!urls.length) return void (await render(env, chat, st, "Send photos or http... image links, then tap ✅ Done."));
    let i = 0;
    for (const url of urls) await env.STATE.put(mediaKey(msg.message_id, i++), JSON.stringify({ url }), { expirationTtl: 3600 });
    return;
  }

  if (!p) return void (await render(env, chat, st, "First choose an option from the menu."));

  // consume the text (if there is an error, do not change the state)
  let consumeErr = null;
  await apply(
    env,
    chat,
    st,
    (s) => {
      consumeErr = consumeText(s, text);
    },
    undefined
  );
  if (consumeErr) {
    const s2 = await getState(env);
    await render(env, chat, s2, "⚠️ " + consumeErr);
  }
}

async function onCallback(env, cb) {
  if (!isOwner(env, cb.from?.id)) return;
  const chat = cb.message.chat.id;
  await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
  const st = await getState(env);
  const parts = (cb.data || "").split(":");
  const [k, v, w] = parts;

  if (k === "h") return void (await onHistory(env, chat, st, parts));
  if (k === "b") return void (await onBlocks(env, chat, st, parts));

  if (k === "m") {
    if (st.container && ["banner", "expand", "buttons", "target"].includes(v))
      return void (await render(env, chat, st, "This option is not available inside an expandable. First tap ⬅️ Back to main message."));
    if (v === "divider") {
      return void (await apply(
        env,
        chat,
        st,
        (s) => (s.container ? s.container.blocks : s.blocks).push({ t: "divider", html: "<hr/>" }),
        "Divider added ✅"
      ));
    }
    return void (await apply(env, chat, st, (s) => startPending(s, v), PROMPT[v]));
  }

  if (k === "bl") {
    const bp = st.pending;
    if (!bp || bp.type !== "buttons" || bp.step !== "blayout")
      return void (await render(env, chat, st, "This step is no longer active."));
    const layout = bp.data.layouts[Number(v)];
    if (!layout) return void (await render(env, chat, st, "Invalid layout."));
    return void (
      await apply(env, chat, st, (s) => {
        s.pending.data.layout = layout;
        s.pending.step = "bname";
      })
    );
  }

  if (k === "bb") {
    if (!st.pending || st.pending.type !== "buttons") return void (await render(env, chat, st, "This step is no longer active."));
    return void (await apply(env, chat, st, (s) => buttonsBack(s.pending)));
  }

  if (k === "o") {
    const wasLink = st.pending && st.pending.step === "link";
    return void (await apply(
      env,
      chat,
      st,
      (s) => toggleOpt(s, v, w),
      st.pending && st.pending.step !== "link" && v === "l" && !st.pending.opts.link ? LINK_PROMPT : wasLink ? "Link skipped." : "Preview updated ✅"
    ));
  }

  if (k === "done") {
    if (!st.pending || st.pending.type !== "media" || st.pending.step !== "collect")
      return void (await render(env, chat, st, "This step is no longer active."));
    const items = await takeMedia(env);
    if (!items.length) return void (await render(env, chat, st, "No photos received yet. Send photos first."));
    return void (await apply(
      env,
      chat,
      st,
      (s) => {
        s.pending.data.imgs = items.slice(0, 50).map((it) => (it.fid ? { fid: it.fid, id: "m" + s.n++ } : { url: it.url }));
        s.pending.ready = true;
        s.pending.step = "ready";
      },
      `${Math.min(items.length, 50)} image(s) received. Choose Slideshow or Collage, then tap ✅ Add.`
    ));
  }

  if (k === "ok") {
    if (!st.pending || !st.pending.ready) return void (await render(env, chat, st, "Send the content first."));
    return void (await apply(
      env,
      chat,
      st,
      (s) => {
        const r = renderPending(s.pending);
        if (s.pending.type === "buttons") s.rows.push(...r.rows);
        else if (s.pending.at != null && s.blocks[s.pending.at]) {
          const old = s.blocks[s.pending.at];
          s.blocks[s.pending.at] = {
            t: s.pending.keepMedia ? old.t : s.pending.type,
            html: r.html,
            media: s.pending.keepMedia ? old.media : r.media,
          };
        } else (s.container ? s.container.blocks : s.blocks).push({ t: s.pending.type, html: r.html, media: r.media });
        s.pending = null;
      },
      "Added ✅ Choose the next block from the menu."
    ));
  }

  if (k === "no") {
    await dropMedia(env);
    st.pending = null;
    return void (await render(env, chat, st, "Cancelled."));
  }

  if (k === "u") {
    let note = "Nothing to undo.";
    if (st.container) {
      if (st.container.blocks.length) note = `Removed the last block (${st.container.blocks.pop().t}) of the expandable.`;
      else note = "The expandable is empty. To remove it completely, tap 🗑 Discard.";
      return void (await render(env, chat, st, note));
    }
    if (st.blocks.length) {
      const b = st.blocks.pop();
      note = `Removed the last block (${b.t}).`;
    } else if (st.rows.length) {
      st.rows.pop();
      note = "Removed the last button row.";
    } else if (st.banner) {
      st.banner = null;
      note = "Banner removed.";
    }
    return void (await render(env, chat, st, note));
  }

  if (k === "clr") {
    await dropMedia(env);
    const f = freshState(st.target);
    f.ui = st.ui;
    f.editing = st.editing || null;
    return void (await render(env, chat, f, "Everything cleared."));
  }

  if (k === "c") {
    // add more to the last (already closed) expandable
    if (v === "reopen") {
      const last = st.blocks[st.blocks.length - 1];
      if (st.container || !last || !last.c) return void (await render(env, chat, st, "To reopen, the last block must be an expandable."));
      return void (await apply(
        env,
        chat,
        st,
        (s) => {
          s.container = s.blocks.pop().c;
        },
        `Expandable "${last.c.title}" reopened. Add more blocks inside.`
      ));
    }
    const c = st.container;
    if (!c) return void (await render(env, chat, st, "No expandable is open."));
    if (v === "open") {
      c.open = !c.open;
      return void (await render(env, chat, st, c.open ? "This expandable will be shown expanded (open)." : "This one will stay collapsed and open when tapped."));
    }
    if (v === "drop") {
      await dropMedia(env);
      st.container = null;
      st.pending = null;
      return void (await render(env, chat, st, "Expandable removed."));
    }
    if (v === "close") {
      if (st.pending) return void (await render(env, chat, st, "First finish the current step with ✅ Add or ❌ Cancel."));
      if (!c.blocks.length) {
        // an empty expandable cannot go into the post, so remove it and go back to the main message
        st.container = null;
        return void (await render(env, chat, st, "The expandable was empty, so it was removed. Back to the main message ✅"));
      }
      return void (await apply(
        env,
        chat,
        st,
        (s) => {
          const inner = s.container.blocks.map((b) => b.html);
          const media = s.container.blocks.flatMap((b) => b.media || []);
          s.blocks.push({ t: "expand", html: detailsHtml(s.container, inner), media, c: JSON.parse(JSON.stringify(s.container)) });
          s.container = null;
        },
        "Expandable added ✅ Back to the main message. Choose the next block."
      ));
    }
    return;
  }

  if (k === "send") {
    if (st.container) return void (await render(env, chat, st, "First tap ⬅️ Back to main message, then Send."));
    if (st.pending) return void (await render(env, chat, st, "First finish the current step with ✅ Add or ❌ Cancel."));
    if (!payload(st, false)) return void (await render(env, chat, st, "Nothing has been added yet."));
    st.confirm = true;
    return void (await render(env, chat, st));
  }

  if (k === "back") {
    st.confirm = false;
    return void (await render(env, chat, st, "Okay."));
  }

  if (k === "yes" || k === "ynew") {
    const pl = payload(st, false);
    if (!pl) return void (await render(env, chat, st, "Nothing has been added yet."));
    const ed = k === "yes" ? st.editing : null;
    if (ed) {
      const r = await tg(env, "editMessageText", { chat_id: ed.chat_id, message_id: ed.message_id, ...pl });
      const same = !r.ok && /not modified/i.test(r.description || "");
      if (r.ok || same) {
        await recordEdited(env, ed.id, st);
        const f = freshState(st.target);
        f.ui = st.ui;
        return void (await render(env, chat, f, same ? `ℹ️ Nothing changed in #${ed.id}.` : `✅ Message #${ed.id} updated in ${ed.name}`));
      }
      st.confirm = false;
      return void (
        await render(env, chat, st, `❌ Could not edit the message:\n${r.description || "?"}\n\n(Edit via Telegram may not support this content, or the message was deleted. Use "Send as new post" instead.)`)
      );
    }
    const target = st.target || channel(env);
    const r = await tg(env, "sendRichMessage", { chat_id: target, ...pl });
    if (r.ok) {
      try {
        await recordSent(env, st, r.result || {}, target);
      } catch (e) {
        console.log("history error", String(e));
      }
      const f = freshState(st.target);
      f.ui = st.ui;
      return void (await render(env, chat, f, `✅ Posted: ${target}`));
    }
    st.confirm = false;
    return void (
      await render(
        env,
        chat,
        st,
        `❌ Could not post to the channel:\n${r.description || "?"}\n\nCheck: is the bot an admin in ${target}? Is the target correct?`
      )
    );
  }
}

async function handle(env, update) {
  try {
    if (update.message) await onMessage(env, update.message);
    else if (update.callback_query) await onCallback(env, update.callback_query);
  } catch (e) {
    console.log("handler error", String(e), e && e.stack);
  }
}

// ---------------------------------------------------------------- worker entry

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReddit(env, false).catch((e) => console.log("reddit cron error", String(e))));
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const secret = (env.WEBHOOK_SECRET || "").trim(); // ignore stray spaces/newlines in the GitHub secret

    // Open this once in a browser: https://<worker-url>/setup?key=<WEBHOOK_SECRET>
    if (req.method === "GET" && url.pathname === "/setup") {
      const key = (url.searchParams.get("key") || "").trim();
      if (!secret || key !== secret) return new Response("forbidden", { status: 403 });
      const r = await tg(env, "setWebhook", {
        url: url.origin + "/webhook",
        secret_token: secret,
        allowed_updates: ["message", "callback_query"],
      });
      return new Response(JSON.stringify(r, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    // GitHub Actions asks which subreddits to read, then sends back the posts it fetched
    if (url.pathname === "/reddit-subs" && req.method === "GET") {
      if (!secret || (url.searchParams.get("key") || "").trim() !== secret) return new Response("forbidden", { status: 403 });
      const r = await getReddit(env);
      return new Response(JSON.stringify(r.watches.map((w) => w.sub)), { headers: { "Content-Type": "application/json" } });
    }
    if (url.pathname === "/reddit-ingest" && req.method === "POST") {
      if (!secret || (url.searchParams.get("key") || "").trim() !== secret) return new Response("forbidden", { status: 403 });
      const body = await req.json();
      const provided = {};
      for (const [sub, posts] of Object.entries(body.subs || {})) provided[sub.toLowerCase()] = posts;
      const out = await runReddit(env, false, null, provided);
      return new Response(JSON.stringify(out));
    }

    if (req.method === "POST" && url.pathname === "/webhook") {
      if (!secret || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret)
        return new Response("forbidden", { status: 403 });
      const update = await req.json();
      ctx.waitUntil(handle(env, update));
      return new Response("ok"); // always 200, otherwise Telegram keeps retrying
    }

    return new Response("rich bot running");
  },
};
