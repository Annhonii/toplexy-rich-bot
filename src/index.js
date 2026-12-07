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
  target: "🎯 Send the channel username (@toplexyupdates), or paste the LINK of a topic of your group.\n(Or simply send /here inside that group topic.)",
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
  [btn("🎞 Slideshow/Collage", "m:media")],
  [btn("🔠 Heading", "m:heading"), btn("➖ Divider", "m:divider"), btn("⬜ Space", "m:space")],
  [btn("🧩 Raw HTML", "m:raw"), btn("📎 Document/File", "m:doc")],
  [btn("🔘 Buttons", "m:buttons"), btn("🎯 Target", "m:target")],
  [btn("🧱 Edit blocks", "b:list"), btn("📜 History", "h:list")],
  ...(st && st.editing ? [[btn("❌ Stop editing", "h:x")]] : []),
  ...(st && st.blocks.length && st.blocks[st.blocks.length - 1].c
    ? [[btn("🔽 Add more to the last expandable", "c:reopen")]]
    : []),
  [btn("↩️ Undo", "u"), btn("🗑 Clear", "clr"), btn(st && st.editing ? "✏️ Update" : "🚀 Send", "send")],
  ...(st && st.editing ? [] : [[btn("⏰ Schedule", "sc:new"), btn("📅 Scheduled", "sc:list")]]),
];

// This menu is shown while an expandable is open: blocks go inside it
const containerKb = (st) => [
  [btn("📝 Text", "m:text"), btn("📋 List", "m:list")],
  [btn("💬 Quote", "m:quote"), btn("📊 Table", "m:table")],
  [btn("🖼 Photo", "m:photo")],
  [btn("🎞 Slideshow/Collage", "m:media"), btn("🔠 Heading", "m:heading")],
  [btn("➖ Divider", "m:divider"), btn("⬜ Space", "m:space")],
  [btn("🧩 Raw HTML", "m:raw"), btn("📎 Document/File", "m:doc")],
  [btn("🧱 Edit blocks inside", "b:list")],
  [btn(tick(st.container.open, "📖 Opened by default"), "c:open")],
  [btn("⬅️ Back to main message", "c:close")],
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

const freshState = (target = null, home = null, tname = null) => ({
  v: 2,
  tname, // saved name of the target (shown instead of the raw link)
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
  home, // null = private chat; {chat, thread} = the builder runs inside a group (topic)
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

const who = (u) => (u ? u.first_name || (u.username ? "@" + u.username : String(u.id)) : "");

async function recordSent(env, st, res, target, by = "") {
  const chat = res.chat || {};
  const topic = parseTarget(target).thread;
  const cid = String(chat.id ?? parseTarget(target).chat_id) + (topic ? "#" + topic : "");
  const name = (chat.title || (chat.username ? "@" + chat.username : parseTarget(target).chat_id)) + (topic ? ` › topic ${topic}` : "");
  const h = await getHist(env);
  h.seq += 1;
  h.counts[cid] = { name, count: ((h.counts[cid] || {}).count || 0) + 1 };
  h.items.unshift({ id: h.seq, chat_id: String(chat.id ?? parseTarget(target).chat_id), key: cid, message_id: res.message_id, name, ts: Date.now(), by, preview: previewOf(st), snap: snapOf(st) });
  h.items = h.items.slice(0, HIST_MAX);
  await env.STATE.put("history", JSON.stringify(h));
}
async function recordEdited(env, id, st, by = "") {
  const h = await getHist(env);
  const it = h.items.find((x) => x.id === id);
  if (it) {
    it.snap = snapOf(st);
    it.preview = previewOf(st);
    it.edited = Date.now();
    it.editedBy = by;
    await env.STATE.put("history", JSON.stringify(h));
  }
}

// plain screen (no preview): replaces the old UI messages
async function screen(env, chat, st, text, kb, previewPl) {
  const dels = dropUi(env, chat, st.ui);
  st.ui = [];
  if (previewPl) {
    const r = await tg(env, "sendRichMessage", { chat_id: chat, ...th(st), ...previewPl });
    if (r.ok && r.result?.message_id) st.ui.push(r.result.message_id);
  }
  const m = await tg(env, "sendMessage", { chat_id: chat, ...th(st), text, reply_markup: { inline_keyboard: kb } });
  if (m.result?.message_id) st.ui.push(m.result.message_id);
  await Promise.all([setState(env, st), dels]);
}

async function onHistory(env, chat, st, parts) {
  const [, v, a, b] = parts;
  const h = await getHist(env);
  const back = [btn("⬅️ Back to builder", "h:back")];
  if (v === "x") {
    const f = freshState(st.target, st.home, st.tname);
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
    kb.push([btn("🗑 Clear all history", "h:cl:all")], back);
    return screen(env, chat, st, `📜 History\nTotal messages sent: ${total}\n\nPick a chat/channel:`, kb);
  }
  if (v === "c") {
    const page = Number(b) || 0;
    const info = h.counts[a];
    const items = h.items.filter((x) => (x.key || x.chat_id) === a);
    const PS = 5;
    const slice = items.slice(page * PS, page * PS + PS);
    const kb = slice.map((x) => [btn(`#${x.id} • ${fmtTime(x.ts)} • ${x.by ? x.by.slice(0, 10) + " • " : ""}${x.preview}`, `h:m:${x.id}`)]);
    const nav = [];
    if (page > 0) nav.push(btn("◀️ Prev", `h:c:${a}:${page - 1}`));
    if ((page + 1) * PS < items.length) nav.push(btn("Next ▶️", `h:c:${a}:${page + 1}`));
    if (nav.length) kb.push(nav);
    kb.push([btn("🗑 Clear this chat's history", `h:cl:${a}`)], [btn("⬅️ Chats", "h:list")]);
    return screen(
      env,
      chat,
      st,
      `📜 ${info ? info.name : a}\nTotal sent: ${info ? info.count : 0}\n(Last ${HIST_MAX} messages are kept for editing; showing ${items.length}.)\n\nTap a message to open it:`,
      kb
    );
  }
  if (v === "cl") {
    const label = a === "all" ? "ALL chats" : (h.counts[a] || {}).name || a;
    return screen(
      env,
      chat,
      st,
      `Clear the history of ${label}?\nThe counts and the saved messages (for editing) will be deleted. Posts already in the channel stay as they are.`,
      [[btn("✅ Yes, clear", `h:cy:${a}`), btn("↩️ No", a === "all" ? "h:list" : `h:c:${a}:0`)]]
    );
  }
  if (v === "cy") {
    if (a === "all") {
      h.counts = {};
      h.items = [];
    } else {
      delete h.counts[a];
      h.items = h.items.filter((x) => (x.key || x.chat_id) !== a);
    }
    await env.STATE.put("history", JSON.stringify(h));
    return screen(env, chat, st, "🧹 History cleared.", [[btn("📜 History", "h:list")], back]);
  }
  if (v === "m") {
    const it = h.items.find((x) => x.id === Number(a));
    if (!it) return screen(env, chat, st, "That message is no longer in history.", [[btn("⬅️ Chats", "h:list")]]);
    const tmp = { ...freshState(), ...it.snap };
    return screen(
      env,
      chat,
      st,
      `Message #${it.id} in ${it.name}\nSent: ${fmtTime(it.ts)}${it.by ? ` by ${it.by}` : ""}${it.edited ? `\nEdited: ${fmtTime(it.edited)}${it.editedBy ? ` by ${it.editedBy}` : ""}` : ""}`,
      [[btn("✏️ Edit this message", `h:e:${it.id}`)], [btn("📨 Forward to a group/topic", `h:f:${it.id}`)], [btn("⬅️ Back", `h:c:${it.key || it.chat_id}:0`)]],
      payload(tmp, false)
    );
  }
  if (v === "f") {
    const it = h.items.find((x) => x.id === Number(a));
    if (!it) return screen(env, chat, st, "That message is no longer in history.", [[btn("⬅️ Chats", "h:list")]]);
    st.fwd = { chat_id: it.chat_id, message_id: it.message_id, copy: false };
    return fwdScreen(env, chat, st);
  }
  if (v === "e") {
    const it = h.items.find((x) => x.id === Number(a));
    if (!it) return screen(env, chat, st, "That message is no longer in history.", [[btn("⬅️ Chats", "h:list")]]);
    await dropMedia(env);
    const f = freshState(st.target, st.home, st.tname);
    Object.assign(f, JSON.parse(JSON.stringify(it.snap)));
    f.ui = st.ui;
    f.editing = { id: it.id, chat_id: it.chat_id, message_id: it.message_id, name: it.name };
    return render(env, chat, f, `✏️ Editing message #${it.id}. Change blocks with the menu (Undo/Clear work too), then tap ✏️ Update.`);
  }
}

// ---------------------------------------------------------------- re-edit the original text of a block

const EDITABLE = ["text", "quote", "heading", "list", "table", "formula", "raw"];
const srcOf = (p) => (EDITABLE.includes(p.type) ? JSON.parse(JSON.stringify({ type: p.type, data: p.data, opts: p.opts })) : undefined);
const unHtml = (h) =>
  String(h || "").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

// blocks made before the source was saved: rebuild what we can from the html (formatting is not recovered)
function deriveSrc(b) {
  if (b.src) return b.src;
  const h = b.html || "";
  if (b.t === "list") {
    const items = [...h.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => ({ text: unHtml(m[1]), checked: /<input[^>]*\schecked/.test(m[1]) })).filter((i) => i.text);
    if (!items.length) return null;
    const kind = /^<ol/.test(h) ? "number" : /<input/.test(h) ? "check" : "bullet";
    return { type: "list", data: { items }, opts: { ...DEFAULT_OPTS.list, kind } };
  }
  if (b.t === "text" || b.t === "quote") {
    const t = unHtml(h.replace(/<br\/?>/g, "\n").replace(/<\/p>\s*<p>/g, "\n\n")).trim();
    return t ? { type: b.t, data: { text: t }, opts: { ...DEFAULT_OPTS[b.t] } } : null;
  }
  if (b.t === "heading") {
    const m = h.match(/^<h([1-6])>/);
    const t = unHtml(h).trim();
    return t ? { type: "heading", data: { text: t }, opts: { ...DEFAULT_OPTS.heading, level: m ? Number(m[1]) : 0 } } : null;
  }
  return null;
}
const srcText = (sr) => {
  const d = sr.data;
  if (sr.type === "list") return d.items.map((i) => (sr.opts.kind === "check" ? (i.checked ? "[x] " : "[ ] ") : "") + i.text).join("\n");
  if (sr.type === "table") return d.rows.map((r) => r.join(" | ")).join("\n");
  if (sr.type === "formula") return d.tex;
  if (sr.type === "raw") return d.html;
  return d.text;
};

// ---------------------------------------------------------------- saved targets (name -> channel/topic)

async function getTargets(env) {
  try {
    const raw = await env.STATE.get("targets");
    if (raw) return JSON.parse(raw);
  } catch {}
  return [];
}
async function saveTarget(env, name, target) {
  const list = (await getTargets(env)).filter((x) => x.name.toLowerCase() !== name.toLowerCase());
  list.push({ name, target });
  await env.STATE.put("targets", JSON.stringify(list.slice(-30)));
}

async function onTargets(env, chat, st, parts) {
  const [, v, a] = parts;
  const list = await getTargets(env);
  const back = [btn("⬅️ Back to builder", "h:back")];
  const i = Number(a);
  if (v === "s") {
    const t = list[i];
    if (!t) return render(env, chat, st, "That target no longer exists.");
    return apply(env, chat, st, (s) => {
      s.target = t.target;
      s.tname = t.name;
    }, `🎯 Target: ${t.name}`);
  }
  if (v === "add") {
    return apply(env, chat, st, (s) => {
      s.pending = { type: "tadd", step: "name", ready: false, data: {}, opts: {} };
    }, "✍️ Send a NAME for this target.\\nExample: Mandir Gang › Memes");
  }
  if (v === "raw") return apply(env, chat, st, (s) => startPending(s, "target"), PROMPT.target);
  if (v === "x") {
    const t = list[i];
    if (t) await env.STATE.put("targets", JSON.stringify(list.filter((_, n) => n !== i)));
    return onTargets(env, chat, st, ["tg", "list"]);
  }
  if (v === "d") {
    if (!list.length) return onTargets(env, chat, st, ["tg", "list"]);
    return screen(env, chat, st, "🗑 Tap a target to delete it:", [...list.map((t, n) => [btn(`🗑 ${t.name}`.slice(0, 50), `tg:x:${n}`)]), [btn("⬅️ Targets", "tg:list")]]);
  }
  // list
  const kb = list.map((t, n) => [btn(`${st.target === t.target ? "✅" : "📌"} ${t.name}`.slice(0, 50), `tg:s:${n}`)]);
  kb.push([btn("➕ Add new target", "tg:add"), ...(list.length ? [btn("🗑 Delete", "tg:d")] : [])]);
  kb.push([btn("⌨️ Type a link/@username (not saved)", "tg:raw")], back);
  return screen(env, chat, st, `🎯 Current target: ${tlabel(st, env)}\\n\\n${list.length ? "Pick a saved target:" : "No saved targets yet. Add one with a name, so you do not have to remember links."}`, kb);
}

// pending "tadd": step 1 = name, step 2 = link / @username / id
async function targetAddInput(env, chat, st, text) {
  const p = st.pending;
  if (p.step === "name") {
    const name = text.split("\\n")[0].trim().slice(0, 40);
    if (!name) return render(env, chat, st, "Send a name for this target.");
    return apply(env, chat, st, (s) => {
      s.pending.data = { name };
      s.pending.step = "link";
    }, `Now send the LINK for "${name}":\\n• topic link (https://t.me/c/…/5) or a channel @username or a group id\\n• or send /here inside that group topic`);
  }
  const t = normTarget(text);
  if (!t) return render(env, chat, st, "Not a valid link. Send a topic link (https://t.me/c/…/5), @channel, a group id, or /here inside the topic.");
  const name = p.data.name;
  await saveTarget(env, name, t);
  return apply(env, chat, st, (s) => {
    s.pending = null;
    s.target = t;
    s.tname = name;
  }, `✅ Saved "${name}" and selected it as the target.`);
}

// ---------------------------------------------------------------- scheduled posts (cron checks every minute)

const IST = 5.5 * 3600e3; // schedule times are in Indian time
const fmtWhen = (ms) => new Date(ms).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

// "18:30" (today, or tomorrow if passed) | "tomorrow 9:00" | "25/12 18:30" | "25/12/2026 18:30" | "in 45m" | "in 2h" -> epoch ms, or null
export function parseWhen(text, now = Date.now()) {
  const t = String(text || "").trim().toLowerCase();
  let m = t.match(/^(?:in\s+|\+)(\d+)\s*(m|min|mins|h|hr|hrs|d)\b/);
  if (m) return now + Number(m[1]) * ({ m: 60e3, min: 60e3, mins: 60e3, h: 3600e3, hr: 3600e3, hrs: 3600e3, d: 86400e3 }[m[2]]);
  const loc = new Date(now + IST); // "wall clock" in IST read through the UTC getters
  const at = (y, mo, d, h, mi) => (h > 23 || mi > 59 ? null : Date.UTC(y, mo, d, h, mi) - IST);
  m = t.match(/^(?:tomorrow|tmrw|kal)\s+(\d{1,2})(?::(\d{2}))?$/);
  if (m) return at(loc.getUTCFullYear(), loc.getUTCMonth(), loc.getUTCDate() + 1, Number(m[1]), Number(m[2] || 0));
  m = t.match(/^(?:today\s+)?(\d{1,2}):(\d{2})$/);
  if (m) {
    let v = at(loc.getUTCFullYear(), loc.getUTCMonth(), loc.getUTCDate(), Number(m[1]), Number(m[2]));
    if (v !== null && v <= now) v += 86400e3;
    return v;
  }
  m = t.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\s+(\d{1,2}):(\d{2})$/);
  if (m) {
    let y = m[3] ? Number(m[3]) : loc.getUTCFullYear();
    if (y < 100) y += 2000;
    let v = at(y, Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]));
    if (v !== null && !m[3] && v <= now) v = at(y + 1, Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]));
    return v;
  }
  return null;
}

async function getSched(env) {
  try {
    const raw = await env.STATE.get("sched");
    if (raw) return JSON.parse(raw);
  } catch {}
  return { seq: 0, items: [] };
}
const putSched = (env, d) => env.STATE.put("sched", JSON.stringify(d));

async function addSchedule(env, chat, st, at, by) {
  const pl = payload(st, false);
  if (!pl) return render(env, chat, st, "Nothing has been added yet.");
  const d = await getSched(env);
  d.seq += 1;
  const item = { id: d.seq, at, target: st.target || channel(env), tname: st.tname || "", by, uid: chat, pl, snap: snapOf(st), preview: previewOf(st), tries: 0 };
  d.items.push(item);
  d.items.sort((a, b) => a.at - b.at);
  await putSched(env, d);
  const f = freshState(st.target, st.home, st.tname);
  f.ui = st.ui;
  return render(env, chat, f, `⏰ Scheduled #${item.id} for ${fmtWhen(at)} (IST) → ${item.tname || prettyTarget(item.target)}`);
}

async function onSched(env, chat, st, parts, by) {
  const [, v, a] = parts;
  const back = [btn("⬅️ Back to builder", "h:back")];
  if (v === "new") {
    if (st.container || st.pending) return render(env, chat, st, "First finish the current step (✅ Add / ❌ Cancel).");
    if (!payload(st, false)) return render(env, chat, st, "Nothing has been added yet.");
    return screen(env, chat, st, `⏰ When should this go out?\nTarget: ${tlabel(st, env)}\nTimes are in Indian time (IST).`, [
      [btn("In 1 hour", "sc:in:60"), btn("In 3 hours", "sc:in:180")],
      [btn("Tomorrow 9:00", "sc:tm:9"), btn("Tomorrow 18:00", "sc:tm:18")],
      [btn("⌨️ Type a time", "sc:type")],
      back,
    ]);
  }
  if (v === "in") return addSchedule(env, chat, st, Date.now() + Number(a) * 60e3, by);
  if (v === "tm") return addSchedule(env, chat, st, parseWhen(`tomorrow ${a}:00`), by);
  if (v === "type")
    return apply(env, chat, st, (s) => {
      s.pending = { type: "sched", step: "time", ready: false, data: {}, opts: {} };
    }, "⌨️ Send the time (Indian time):\n• 18:30  (today, or tomorrow if passed)\n• tomorrow 9:00\n• 25/12 18:30\n• in 45m  or  in 2h");
  const d = await getSched(env);
  if (v === "list") {
    const kb = d.items.map((x) => [btn(`#${x.id} • ${fmtWhen(x.at)} • ${(x.tname || prettyTarget(x.target)).slice(0, 14)} • ${x.preview}`.slice(0, 60), `sc:o:${x.id}`)]);
    kb.push(back);
    return screen(env, chat, st, d.items.length ? `📅 Scheduled posts (${d.items.length}) — Indian time` : "📅 Nothing is scheduled.", kb);
  }
  const it = d.items.find((x) => x.id === Number(a));
  if (!it) return screen(env, chat, st, "That scheduled post no longer exists (maybe it was already sent).", [[btn("📅 Scheduled", "sc:list")], back]);
  if (v === "o")
    return screen(
      env,
      chat,
      st,
      `⏰ #${it.id}\nSends: ${fmtWhen(it.at)} (IST)\nTo: ${it.tname || prettyTarget(it.target)}${it.by ? `\nBy: ${it.by}` : ""}`,
      [
        [btn("🚀 Send now", `sc:now:${it.id}`), btn("✏️ Edit", `sc:e:${it.id}`)],
        [btn("🕒 Change time", `sc:t:${it.id}`), btn("🗑 Cancel it", `sc:x:${it.id}`)],
        [btn("⬅️ Back", "sc:list")],
      ],
      it.pl
    );
  if (v === "x") {
    d.items = d.items.filter((x) => x.id !== it.id);
    await putSched(env, d);
    return onSched(env, chat, st, ["sc", "list"], by);
  }
  if (v === "now") {
    d.items = d.items.filter((x) => x.id !== it.id);
    await putSched(env, d);
    const r = await sendScheduled(env, it);
    if (!r.ok) {
      d.items.push(it);
      await putSched(env, d);
    }
    return screen(env, chat, st, r.ok ? `✅ #${it.id} sent.` : `❌ Could not send #${it.id}: ${r.description || "?"}`, [[btn("📅 Scheduled", "sc:list")], back]);
  }
  if (v === "e") {
    // load it back into the builder and remove it from the schedule
    d.items = d.items.filter((x) => x.id !== it.id);
    await putSched(env, d);
    await dropMedia(env);
    const f = freshState(it.target, st.home, it.tname || null);
    Object.assign(f, JSON.parse(JSON.stringify(it.snap)));
    f.ui = st.ui;
    return render(env, chat, f, `✏️ Scheduled post #${it.id} is back in the builder (removed from the schedule). Change it, then tap ⏰ Schedule again.`);
  }
  if (v === "t")
    return apply(env, chat, st, (s) => {
      s.pending = { type: "sched", step: "time", ready: false, data: { id: it.id }, opts: {} };
    }, `🕒 New time for #${it.id} (Indian time):\n• 18:30 • tomorrow 9:00 • 25/12 18:30 • in 45m`);
}

async function schedInput(env, chat, st, text, by) {
  const at = parseWhen(text);
  if (!at) return render(env, chat, st, "I could not read that time. Try: 18:30 • tomorrow 9:00 • 25/12 18:30 • in 45m");
  if (at <= Date.now() + 20e3) return render(env, chat, st, "That time is already past. Send a future time.");
  const id = st.pending.data && st.pending.data.id;
  if (id) {
    const d = await getSched(env);
    const it = d.items.find((x) => x.id === id);
    if (it) {
      it.at = at;
      d.items.sort((x, y) => x.at - y.at);
      await putSched(env, d);
    }
    st.pending = null;
    return render(env, chat, st, it ? `🕒 #${id} moved to ${fmtWhen(at)} (IST).` : "That scheduled post no longer exists.");
  }
  st.pending = null;
  return addSchedule(env, chat, st, at, by);
}

function sendScheduled(env, it) {
  const tt = parseTarget(it.target);
  return tg(env, "sendRichMessage", { chat_id: tt.chat_id, ...(tt.thread ? { message_thread_id: tt.thread } : {}), ...it.pl });
}

// called by the cron trigger every minute
async function runSchedule(env) {
  const d = await getSched(env);
  const now = Date.now();
  const due = d.items.filter((x) => x.at <= now);
  if (!due.length) return;
  d.items = d.items.filter((x) => x.at > now);
  await putSched(env, d); // taken out first, so a slow send cannot be picked up twice
  const retry = [];
  for (const it of due) {
    const r = await sendScheduled(env, it);
    if (r.ok) {
      try {
        await recordSent(env, it.snap, r.result || {}, it.target, it.by || "");
      } catch (e) {
        console.log("history error", String(e));
      }
      continue;
    }
    it.tries = (it.tries || 0) + 1;
    if (it.tries < 3) {
      it.at = now + 2 * 60e3; // try again in 2 minutes
      retry.push(it);
    } else if (it.uid) {
      await tg(env, "sendMessage", { chat_id: it.uid, text: `❌ Scheduled post #${it.id} (${it.tname || prettyTarget(it.target)}) could not be sent after 3 tries:\n${r.description || "?"}` });
    }
  }
  if (retry.length) {
    const d2 = await getSched(env);
    d2.items.push(...retry);
    d2.items.sort((a, b) => a.at - b.at);
    await putSched(env, d2);
  }
}

// ---------------------------------------------------------------- forward a message to a group/topic

// st.fwd = { chat_id, message_id, copy } : the message that will be forwarded
async function fwdScreen(env, chat, st, note) {
  const f = st.fwd;
  return screen(
    env,
    chat,
    st,
    note || "📨 Where should this message go?\nTap the button for your current target, or send a topic link / @channel / group id.\n(Tip: send /here inside a group topic to make it the target.)",
    [
      [btn(`🎯 Send to: ${tlabel(st, env)}`.slice(0, 60), "f:go")],
      [btn(`🔁 Mode: ${f.copy ? "Copy (no source)" : "Forward (with source)"}`, "f:m")],
      [btn("❌ Cancel", "f:x")],
    ]
  );
}

async function doForward(env, chat, st, target) {
  const f = st.fwd;
  const tt = parseTarget(target);
  const r = await tg(env, f.copy ? "copyMessage" : "forwardMessage", {
    chat_id: tt.chat_id,
    ...(tt.thread ? { message_thread_id: tt.thread } : {}),
    from_chat_id: f.chat_id,
    message_id: f.message_id,
  });
  if (r.ok) {
    st.fwd = null;
    return render(env, chat, st, `✅ ${f.copy ? "Copied" : "Forwarded"} to ${prettyTarget(target)}`);
  }
  return fwdScreen(env, chat, st, `❌ Could not ${f.copy ? "copy" : "forward"}: ${r.description || "?"}\n\nIs the bot a member of ${prettyTarget(target)} and allowed to post there? Try the other mode, or send another target.`);
}

async function onFwd(env, chat, st, v) {
  if (!st.fwd) return render(env, chat, st, "Nothing to forward. Forward a message to me, or open it from 📜 History.");
  if (v === "x") {
    st.fwd = null;
    return render(env, chat, st, "Cancelled.");
  }
  if (v === "m") {
    st.fwd.copy = !st.fwd.copy;
    return fwdScreen(env, chat, st);
  }
  if (v === "go") return doForward(env, chat, st, st.target || channel(env));
}

// ---------------------------------------------------------------- edit existing blocks

const REPLACEABLE = ["doc", "text", "quote", "list", "table", "formula", "heading", "raw"];
// the "add a block" choices, used for inserting (action "i") and replacing (action "q")
const typeGrid = (act, i) => [
  [btn("📝 Text", `b:${act}:${i}:text`), btn("📋 List", `b:${act}:${i}:list`), btn("💬 Quote", `b:${act}:${i}:quote`)],
  [btn("📊 Table", `b:${act}:${i}:table`), btn("🔠 Heading", `b:${act}:${i}:heading`)],
  [btn("🖼 Photo", `b:${act}:${i}:photo`), btn("🎞 Slideshow/Collage", `b:${act}:${i}:media`)],
  [btn("➖ Divider", `b:${act}:${i}:divider`), btn("⬜ Space", `b:${act}:${i}:space`), btn("📎 File", `b:${act}:${i}:doc`)],
  [btn("🧩 Raw HTML", `b:${act}:${i}:raw`)],
];

async function onBlocks(env, chat, st, parts) {
  const [, v, a] = parts;
  const i = Number(a);
  if (v === "noop") return;
  if (v === "o") {
    const blk = st.blocks[i];
    if (st.container || st.pending || !blk || !blk.c)
      return render(env, chat, st, "This expandable cannot be reopened. (Expandables changed with Edit HTML can only be edited as HTML.)");
    return apply(env, chat, st, (s) => {
      const orig = s.blocks.splice(i, 1)[0];
      s.container = JSON.parse(JSON.stringify(orig.c));
      s.container.at = i;
      s.container.orig = orig;
    }, `Expandable "${blk.c.title}" is open. Add text, photos, files, etc. inside it, then tap ⬅️ Back to main message. It stays at position ${i + 1}.`);
  }
  if (st.pending)
    return render(env, chat, st, "First finish the current step (✅ Add / ❌ Cancel).");
  const inside = !!st.container; // editing blocks inside an open expandable
  const arr = inside ? st.container.blocks : st.blocks;
  const A = (s) => (s.container ? s.container.blocks : s.blocks);
  const back = [btn("⬅️ Back to builder", "h:back")];
  if (v === "list") {
    if (!arr.length && (inside || !st.banner)) return screen(env, chat, st, "No blocks yet. Add something first.", [back]);
    const kb = arr.map((b, n) => [btn(`${n + 1}. ${b.t} • ${(stripTags(b.html) || "—").slice(0, 30)}`, `b:s:${n}`)]);
    if (!inside && st.banner) kb.unshift([btn("🖼 Banner (tap to replace)", "b:n")]); // only for posts that already have a banner
    kb.push(back);
    return screen(env, chat, st, inside ? `🧱 Blocks inside "${st.container.title}": pick one to edit, move or delete:` : "🧱 Pick a block to edit, move or delete:", kb);
  }
  if (v === "n" && !inside) {
    const kb = [[btn(st.banner ? "🔁 Replace banner" : "➕ Add banner", "b:nr")]];
    if (st.banner) kb.push([btn("🗑 Remove banner", "b:nx")]);
    kb.push([btn("⬅️ Blocks", "b:list")]);
    return screen(env, chat, st, st.banner ? "🖼 Current banner is shown above." : "🖼 No banner yet.", kb, st.banner ? payload({ ...freshState(), banner: st.banner, blocks: [{ t: "space", html: "<p>&nbsp;</p>" }] }, false) : undefined);
  }
  if (v === "nr" && !inside) return apply(env, chat, st, (s) => startPending(s, "banner"), PROMPT.banner);
  if (v === "nx" && !inside) return apply(env, chat, st, (s) => void (s.banner = null), "Banner removed ✅");
  const b = arr[i];
  if (!b) return screen(env, chat, st, "That block no longer exists.", [back]);
  if (v === "s") {
    const kb = [];
    if (EDITABLE.includes(b.t) && deriveSrc(b)) kb.push([btn("✏️ Edit text (your text + format are kept)", `b:w:${i}`)]);
    if (!inside && b.t === "expand" && b.c) kb.push([btn("🔽 Open this expandable (add files/text/photos inside)", `b:o:${i}`)]);
    if (!inside && b.t === "expand" && b.c) kb.push([btn(tick(b.c.open, "📖 Opened by default"), `b:t:${i}`)]);
    if (b.t !== "divider") kb.push([btn("✏️ Edit HTML (change text in place)", `b:e:${i}`)]);
    kb.push([btn("🔁 Replace with new content", `b:r:${i}`)]);
    kb.push([btn("⬆️ Move up", `b:u:${i}`), btn("⬇️ Move down", `b:d:${i}`)]);
    kb.push([btn("🗑 Delete", `b:x:${i}`)]);
    kb.push([btn("➕ Add a new block right after this one:", "b:noop")]);
    kb.push(...typeGrid("i", i));
    kb.push([btn("⬅️ Blocks", "b:list")]);
    return screen(env, chat, st, `Block ${i + 1} (${b.t})`, kb, payload({ ...freshState(), blocks: [b] }, false));
  }
  if (v === "t") {
    if (inside || !b.c) return;
    return apply(env, chat, st, (s) => {
      const c = s.blocks[i].c;
      c.open = !c.open;
      s.blocks[i].html = detailsHtml(c, c.blocks.map((x) => x.html));
    }, b.c.open ? `"${b.c.title}" will now be collapsed by default.` : `"${b.c.title}" will now be opened by default.`);
  }
  if (v === "i") {
    const type = parts[3];
    if (type === "divider" || type === "space") {
      return apply(env, chat, st, (s) => {
        A(s).splice(i + 1, 0, type === "divider" ? { t: "divider", html: "<hr/>" } : { t: "space", html: "<p>&nbsp;</p>" });
      }, `${type === "divider" ? "Divider" : "Blank line"} added after block ${i + 1} ✅`);
    }
    if (!PROMPT[type]) return;
    return apply(env, chat, st, (s) => {
      startPending(s, type);
      s.pending.insertAt = i + 1;
    }, PROMPT[type]);
  }
  if (v === "w") {
    const sr = deriveSrc(b);
    if (!sr) return screen(env, chat, st, "This block cannot be edited as text. Use ✏️ Edit HTML.", [[btn("⬅️ Blocks", "b:list")]]);
    const txt = srcText(sr);
    await tg(env, "sendMessage", { chat_id: chat, ...th(st), text: `<code>${esc(txt).slice(0, 3900)}</code>`, parse_mode: "HTML" });
    return apply(env, chat, st, (s) => {
      startPending(s, sr.type);
      s.pending.data = JSON.parse(JSON.stringify(sr.data));
      s.pending.opts = JSON.parse(JSON.stringify(sr.opts));
      s.pending.ready = true;
      s.pending.step = "ready";
      s.pending.at = i;
    }, "✏️ The current text is sent above (tap it to copy). Send the corrected text, or just change the format below. Then tap ✅ Add to save.");
  }
  if (v === "e") {
    await tg(env, "sendMessage", { chat_id: chat, ...th(st), text: b.html });
    return apply(env, chat, st, (s) => {
      startPending(s, "raw");
      s.pending.at = i;
      s.pending.keepMedia = true;
    }, "✏️ The current HTML of the block is sent above. Copy it, change what you need and send it back.");
  }
  if (v === "r") {
    // pick what the block should become (any type)
    return screen(env, chat, st, `🔁 Replace block ${i + 1} with:`, [...typeGrid("q", i), [btn("⬅️ Back", `b:s:${i}`)]]);
  }
  if (v === "q") {
    const type = parts[3];
    if (type === "divider" || type === "space") {
      return apply(env, chat, st, (s) => {
        A(s)[i] = type === "divider" ? { t: "divider", html: "<hr/>" } : { t: "space", html: "<p>&nbsp;</p>" };
      }, `Block ${i + 1} replaced ✅`);
    }
    if (!PROMPT[type]) return;
    return apply(env, chat, st, (s) => {
      startPending(s, type);
      s.pending.at = i;
    }, PROMPT[type]);
  }
  if (v === "u" || v === "d") {
    const j = v === "u" ? i - 1 : i + 1;
    if (j < 0 || j >= arr.length) return render(env, chat, st, "Can't move it further.");
    return apply(env, chat, st, (s) => {
      const x = A(s);
      [x[i], x[j]] = [x[j], x[i]];
    }, `Moved to position ${j + 1} ✅`);
  }
  if (v === "x") {
    return apply(env, chat, st, (s) => {
      A(s).splice(i, 1);
    }, `Block ${i + 1} deleted ✅`);
  }
}

// ---------------------------------------------------------------- edit existing buttons

async function onButtons(env, chat, st, parts) {
  const [, v, a, b] = parts;
  const i = Number(a);
  const j = Number(b);
  const back = [btn("⬅️ Back to builder", "h:back")];
  if (st.container || st.pending)
    return render(env, chat, st, "First finish the current step (✅ Add / ❌ Cancel) or go back to the main message.");
  const bt = st.rows[i] && st.rows[i][j];

  if (v === "add") return apply(env, chat, st, (s) => startPending(s, "buttons"), PROMPT.buttons);
  if (v === "clr") return apply(env, chat, st, (s) => void (s.rows = []), "All buttons removed.");
  if (v === "list") {
    if (!st.rows.length) return apply(env, chat, st, (s) => startPending(s, "buttons"), PROMPT.buttons);
    const kb = st.rows.map((row, ri) => row.map((x, ci) => btn(`✏️ ${x.text}`.slice(0, 40), `r:s:${ri}:${ci}`)));
    kb.push([btn("➕ Add new buttons", "r:add"), btn("🗑 Remove all", "r:clr")], back);
    return screen(env, chat, st, "🔘 Tap a button to change its name or link, or delete it.\n(The layout of this keyboard is the same as in the post.)", kb);
  }
  if (!bt) return screen(env, chat, st, "That button no longer exists.", [[btn("⬅️ Buttons", "r:list")]]);
  if (v === "s")
    return screen(env, chat, st, `Button: ${bt.text}\nLink: ${bt.url}`, [
      [btn("✏️ Change name", `r:n:${i}:${j}`), btn("🔗 Change link", `r:l:${i}:${j}`)],
      [btn("🗑 Delete this button", `r:d:${i}:${j}`)],
      [btn("⬅️ Buttons", "r:list")],
    ]);
  if (v === "n" || v === "l")
    return apply(
      env,
      chat,
      st,
      (s) => {
        s.pending = { type: "bedit", step: "bedit", ready: false, data: { i, j, field: v === "n" ? "name" : "link" }, opts: {} };
        s.confirm = false;
      },
      v === "n" ? `Send the new NAME for "${bt.text}".` : `Send the new LINK for "${bt.text}" (https://...). Current: ${bt.url}`
    );
  if (v === "d")
    return apply(env, chat, st, (s) => {
      s.rows[i].splice(j, 1);
      if (!s.rows[i].length) s.rows.splice(i, 1);
    }, `Button "${bt.text}" deleted ✅`);
}

// ---------------------------------------------------------------- render (preview + menu)

function statusLine(env, st) {
  return (
    `Blocks: ${st.blocks.length} • Banner: ${st.banner ? "✅" : "—"} • Button rows: ${st.rows.length}\n` +
    `Target: ${tlabel(st, env)}` +
    (st.editing ? `\n✏️ Editing message #${st.editing.id} (${st.editing.name})` : "") +
    (st.container ? `\n🔽 Expandable "${st.container.title}": ${st.container.blocks.length} block(s) inside` : "")
  );
}

// Sends the preview + menu. If Telegram rejects the preview, returns the error text (and does not send the menu).
// A target is "@channel", "-100123" or "<chat>#<topic id>" (a topic of a group)
const parseTarget = (t) => {
  const m = String(t || "").match(/^(.+)#(\d+)$/);
  // topic id 1 is the "General" topic: Telegram wants NO message_thread_id for it
  return m ? { chat_id: m[1], thread: Number(m[2]) === 1 ? null : Number(m[2]), general: Number(m[2]) === 1 } : { chat_id: String(t || ""), thread: null };
};
const prettyTarget = (t) => {
  const x = parseTarget(t);
  return x.thread ? `${x.chat_id} › topic ${x.thread}` : x.general ? `${x.chat_id} › General` : String(t);
};
// topic ids only exist for real forum topics; replies in a normal group also carry a thread id
const topicOf = (m) => (m && m.is_topic_message && m.message_thread_id && m.message_thread_id !== 1 ? m.message_thread_id : null);

// text -> "@channel" | "-100123" | "<chat>#<topic>" or null
function normTarget(text) {
  let t = String(text || "").trim();
  let m = t.match(/^https?:\/\/t\.me\/c\/(\d+)\/(\d+)(?:\/\d+)?/i); // private group topic link
  if (m) t = `-100${m[1]}#${m[2]}`;
  else if ((m = t.match(/^https?:\/\/t\.me\/([A-Za-z0-9_]{4,})\/(\d+)(?:\/\d+)?/i))) t = `@${m[1]}#${m[2]}`; // public group topic link
  else if ((m = t.match(/^https?:\/\/t\.me\/([A-Za-z0-9_]{4,})\/?$/i))) t = "@" + m[1];
  return /^(@[A-Za-z0-9_]{4,}|-?\d{5,})(#\d+)?$/.test(t) ? t : null;
}

// name shown for the target: the saved name if there is one, else the link/username
const tlabel = (st, env) => (st.tname ? st.tname : prettyTarget(st.target || channel(env)));

const th = (st) => (st && st.home && st.home.thread ? { message_thread_id: st.home.thread } : {});

// deletes the old menu/preview messages in parallel; the caller awaits the result later, while the new ones are being sent
const dropUi = (env, chat, ids) => Promise.all((ids || []).map((id) => tg(env, "deleteMessage", { chat_id: chat, message_id: id })));

async function render(env, chat, st, note) {
  const dels = dropUi(env, chat, st.ui);
  st.ui = [];

  const pl = payload(st, true);
  if (pl) {
    const r = await tg(env, "sendRichMessage", { chat_id: chat, ...th(st), ...pl });
    if (!r.ok) {
      await dels;
      return r.description || "unknown error";
    }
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
      : `Send to ${tlabel(st, env)}?`
    : note || auto || idle;
  const m = await tg(env, "sendMessage", {
    chat_id: chat,
    ...th(st),
    text: `${head}\n\n${statusLine(env, st)}`,
    reply_markup: { inline_keyboard: kb },
  });
  if (m.result?.message_id) st.ui.push(m.result.message_id);
  else if (!m.ok && st.home) {
    // could not write in the group/topic: tell the owner privately
    const owner = String(env.OWNER_ID || "").split(",")[0].trim();
    if (owner) await tg(env, "sendMessage", { chat_id: owner, text: `⚠️ Could not send the menu in the group: ${m.description || "?"}\n(Is the bot a member and allowed to send messages there / in that topic?)` });
  }
  await Promise.all([setState(env, st), dels]);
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

  if (p.type === "bedit") {
    const row = st.rows[d.i];
    const b = row && row[d.j];
    if (!b) {
      st.pending = null;
      return "That button no longer exists.";
    }
    if (d.field === "name") {
      const name = text.split("\n")[0].trim();
      if (!name) return "The name is empty.";
      b.text = name.slice(0, 64);
    } else {
      const url = text.split("\n")[0].trim();
      if (!/^(https?:\/\/|tg:\/\/|mailto:)\S+$/i.test(url)) return "Invalid link. Send a link starting with https://...";
      b.url = url;
    }
    st.pending = null;
    return null;
  }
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
      {
        const t = normTarget(text);
        if (!t) return "Send a channel username (@channel), or paste the link of a topic (https://t.me/c/…/…), or send /here inside the topic.";
        st.target = t;
        st.tname = null;
      }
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

async function onMessage(env, msg) {
  const c0 = (msg.text || "").startsWith("/") ? msg.text.trim().split(/\s+/)[0].split("@")[0].toLowerCase() : "";
  if (msg.from?.id === 1087968824 && (c0 === "/new" || c0 === "/post")) {
    // posting as an anonymous group admin: Telegram hides who you are
    await tg(env, "sendMessage", {
      chat_id: msg.chat.id,
      ...(topicOf(msg) ? { message_thread_id: topicOf(msg) } : {}),
      text: "You are sending this as an anonymous admin, so I cannot tell it is you. Turn off \"Remain anonymous\" in your admin rights for this group and try again.",
    });
    return;
  }
  if (c0 === "/here") {
    // sets the post target to this group (and topic, if you are inside one)
    if (!isOwner(env, msg.from?.id)) return;
    const say2 = (text) => tg(env, "sendMessage", { chat_id: msg.chat.id, ...(topicOf(msg) ? { message_thread_id: topicOf(msg) } : {}), text });
    if (msg.chat.type === "private") return void (await say2("Send /here inside the group (or its topic) where the posts should go."));
    const stH = await getState(env);
    stH.target = String(msg.chat.id) + (topicOf(msg) ? "#" + topicOf(msg) : "");
    stH.tname = null;
    let savedAs = "";
    if (stH.pending && stH.pending.type === "tadd" && stH.pending.step === "link") {
      // you were adding a named target: /here inside the topic gives the link
      savedAs = stH.pending.data.name;
      await saveTarget(env, savedAs, stH.target);
      stH.tname = savedAs;
      stH.pending = null;
    }
    await setState(env, stH);
    return void (await say2(`🎯 ${savedAs ? `Saved as "${savedAs}". ` : ""}Posts will now go to this ${topicOf(msg) ? "topic" : "group"} (${prettyTarget(stH.target)}). Make sure the bot is allowed to post here.`));
  }
  if (c0 === "/id") {
    // helper: shows your user id and this chat/topic id (only for owners)
    if (!isOwner(env, msg.from?.id)) return;
    await tg(env, "sendMessage", {
      chat_id: msg.chat.id,
      ...(topicOf(msg) ? { message_thread_id: topicOf(msg) } : {}),
      text: `user: ${msg.from.id}\nchat: ${msg.chat.id} (${msg.chat.type})${topicOf(msg) ? `\ntopic: ${topicOf(msg)}` : ""}`,
    });
    return;
  }
  if (!isOwner(env, msg.from?.id)) return; // private bot
  const chat = msg.chat.id;
  const isPrivate = msg.chat.type === "private";
  const thread = topicOf(msg);
  const text = (msg.text || "").trim();
  const caption = (msg.caption || "").trim();
  const st = await getState(env);
  const p = st.pending;
  if (!isPrivate) {
    // In a group the bot reacts only to /new, /post and to REPLIES to its own messages (so it never hijacks normal chat)
    const c = text.startsWith("/") ? text.split(/\s+/)[0].split("@")[0].toLowerCase() : "";
    const botId = String(env.BOT_TOKEN || "").split(":")[0];
    const toBot = !!msg.reply_to_message && String(msg.reply_to_message.from?.id) === botId;
    if (!(c === "/new" || c === "/post" || toBot)) return;
    st.home = { chat, thread }; // the session follows the place where you talk to it
  } else st.home = null;

  // commands
  if (text.startsWith("/")) {
    const cmd = text.split(/\s+/)[0].split("@")[0].toLowerCase();
    if (cmd === "/new" || cmd === "/post") {
      await dropMedia(env);
      const f = freshState(st.target, st.home, st.tname);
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

  // forward a message to a group/topic: forward (or send) any message to me, or open one from History
  if (isPrivate && !p) {
    if (msg.forward_origin || msg.forward_date) {
      st.fwd = { chat_id: chat, message_id: msg.message_id, copy: false };
      return void (await fwdScreen(env, chat, st));
    }
    if (st.fwd && text) {
      const t = normTarget(text);
      if (t) return void (await doForward(env, chat, st, t));
      return void (await fwdScreen(env, chat, st, "That is not a valid target. Send a topic link, @channel or a group id, or tap a button."));
    }
  }

  if (p && p.type === "sched" && text && !text.startsWith("/")) return void (await schedInput(env, chat, st, text, who(msg.from)));
  if (p && p.type === "tadd" && text && !text.startsWith("/")) return void (await targetAddInput(env, chat, st, text));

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
  const st = await getState(env);
  st.home = cb.message.chat.type === "private" ? null : { chat, thread: topicOf(cb.message) };
  const parts = (cb.data || "").split(":");
  const [k, v, w] = parts;
  if (k !== "f") st.fwd = null;

  if (k === "h") return void (await onHistory(env, chat, st, parts));
  if (k === "r") return void (await onButtons(env, chat, st, parts));
  if (k === "f") return void (await onFwd(env, chat, st, v));
  if (k === "tg") return void (await onTargets(env, chat, st, parts));
  if (k === "sc") return void (await onSched(env, chat, st, parts, who(cb.from)));
  if (k === "b") return void (await onBlocks(env, chat, st, parts));

  if (k === "m") {
    if (st.container && ["banner", "expand", "buttons", "target"].includes(v))
      return void (await render(env, chat, st, "This option is not available inside an expandable. First tap ⬅️ Back to main message."));
    if (v === "target" && !st.container && !st.pending) return void (await onTargets(env, chat, st, ["tg", "list"]));
    if (v === "buttons" && !st.container && !st.pending && st.rows.length) return void (await onButtons(env, chat, st, ["r", "list"]));
    if (v === "space") {
      return void (await apply(
        env,
        chat,
        st,
        (s) => (s.container ? s.container.blocks : s.blocks).push({ t: "space", html: "<p>&nbsp;</p>" }),
        "Blank line added ✅"
      ));
    }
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
        else if (s.pending.insertAt != null) {
          const X = s.container ? s.container.blocks : s.blocks;
          X.splice(Math.min(s.pending.insertAt, X.length), 0, { t: s.pending.type, html: r.html, media: r.media, src: srcOf(s.pending) });
        } else if (s.pending.at != null && (s.container ? s.container.blocks : s.blocks)[s.pending.at]) {
          const X = s.container ? s.container.blocks : s.blocks;
          const old = X[s.pending.at];
          X[s.pending.at] = {
            t: s.pending.keepMedia ? old.t : s.pending.type,
            html: r.html,
            media: s.pending.keepMedia ? old.media : r.media,
            ...(s.pending.keepMedia ? {} : { src: srcOf(s.pending) }),
          };
        } else (s.container ? s.container.blocks : s.blocks).push({ t: s.pending.type, html: r.html, media: r.media, src: srcOf(s.pending) });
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
    const f = freshState(st.target, st.home, st.tname);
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
      return void (await render(env, chat, st, c.open ? "📖 This expandable will be OPEN by default." : "This expandable will be collapsed by default (opens when tapped)."));
    }
    if (v === "drop") {
      await dropMedia(env);
      const o = st.container.orig;
      const at = st.container.at;
      st.container = null;
      st.pending = null;
      if (o && at != null) {
        st.blocks.splice(Math.min(at, st.blocks.length), 0, o); // reopened one: discarding restores it as it was
        return void (await render(env, chat, st, "Changes discarded, the expandable is back as it was."));
      }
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
          const at = s.container.at;
          delete s.container.at;
          delete s.container.orig;
          const inner = s.container.blocks.map((b) => b.html);
          const media = s.container.blocks.flatMap((b) => b.media || []);
          const nb = { t: "expand", html: detailsHtml(s.container, inner), media, c: JSON.parse(JSON.stringify(s.container)) };
          if (at != null) s.blocks.splice(Math.min(at, s.blocks.length), 0, nb);
          else s.blocks.push(nb);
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
        await recordEdited(env, ed.id, st, who(cb.from));
        const f = freshState(st.target, st.home, st.tname);
        f.ui = st.ui;
        return void (await render(env, chat, f, same ? `ℹ️ Nothing changed in #${ed.id}.` : `✅ Message #${ed.id} updated in ${ed.name}`));
      }
      st.confirm = false;
      return void (
        await render(env, chat, st, `❌ Could not edit the message:\n${r.description || "?"}\n\n(Edit via Telegram may not support this content, or the message was deleted. Use "Send as new post" instead.)`)
      );
    }
    const target = st.target || channel(env);
    const tt = parseTarget(target);
    const r = await tg(env, "sendRichMessage", { chat_id: tt.chat_id, ...(tt.thread ? { message_thread_id: tt.thread } : {}), ...pl });
    if (r.ok) {
      try {
        await recordSent(env, st, r.result || {}, target, who(cb.from));
      } catch (e) {
        console.log("history error", String(e));
      }
      const f = freshState(st.target, st.home, st.tname);
      f.ui = st.ui;
      return void (await render(env, chat, f, `✅ Posted: ${st.tname || prettyTarget(target)}`));
    }
    st.confirm = false;
    return void (
      await render(
        env,
        chat,
        st,
        `❌ Could not post to the channel:\n${r.description || "?"}\n\nCheck: is the bot a member/admin of ${st.tname || prettyTarget(target)} and allowed to post there? Is the topic correct?`
      )
    );
  }
}

const COMMANDS = [
  { command: "new", description: "Start a new post" },
  { command: "post", description: "Start a new post (same as /new)" },
  { command: "cancel", description: "Cancel the current step" },
  { command: "here", description: "Send posts to this group/topic" },
  { command: "id", description: "Show your id, chat id and topic id" },
  { command: "start", description: "Help" },
];
const CMD_FLAG = "cmds_v4";
let CMDS_DONE = false;
// shows the "/" command list in private chats and in groups
async function setCommands(env) {
  const out = [];
  for (const scope of [{ type: "default" }, { type: "all_private_chats" }, { type: "all_group_chats" }])
    out.push(await tg(env, "setMyCommands", { commands: COMMANDS, scope }));
  return out;
}

async function handle(env, update) {
  try {
    if (!CMDS_DONE) {
      if ((await env.STATE.get(CMD_FLAG)) !== "1") {
        const r = await setCommands(env);
        if (r.every((x) => x.ok)) await env.STATE.put(CMD_FLAG, "1");
      }
      CMDS_DONE = true; // remembered while this worker instance lives: no KV read on every update
    }
    if (update.message) await onMessage(env, update.message);
    else if (update.callback_query) {
      const cb = update.callback_query;
      // answer the button tap in parallel with the real work (it only stops the spinner)
      const ack = isOwner(env, cb.from?.id) ? tg(env, "answerCallbackQuery", { callback_query_id: cb.id }) : null;
      try {
        await onCallback(env, cb);
      } finally {
        await ack;
      }
    }
  } catch (e) {
    console.log("handler error", String(e), e && e.stack);
  }
}

// ---------------------------------------------------------------- worker entry

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runSchedule(env).catch((e) => console.log("schedule error", String(e))));
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const secret = (env.WEBHOOK_SECRET || "").trim(); // ignore stray spaces/newlines in the GitHub secret

    // Open this once in a browser: https://<worker-url>/setup?key=<WEBHOOK_SECRET>
    if (req.method === "GET" && url.pathname === "/setup") {
      const key = (url.searchParams.get("key") || "").trim();
      if (!secret || key !== secret) return new Response("forbidden", { status: 403 });
      await setCommands(env);
      await env.STATE.delete(CMD_FLAG);
      const r = await tg(env, "setWebhook", {
        url: url.origin + "/webhook",
        secret_token: secret,
        allowed_updates: ["message", "callback_query"],
      });
      return new Response(JSON.stringify(r, null, 2), { headers: { "Content-Type": "application/json" } });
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
