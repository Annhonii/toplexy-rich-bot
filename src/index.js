// Cloudflare Worker: step-by-step Rich Message builder bot (Telegram Bot API 10.x, sendRichMessage)
// Webhook mode. State KV me rehta hai (binding: STATE).
//
// Env:
//   BOT_TOKEN       (secret)  BotFather token
//   OWNER_IDS        (secret)  tumhara numeric Telegram user id
//   WEBHOOK_SECRET  (secret)  random string, sirf A-Z a-z 0-9 _ -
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
  buttons: {},
  banner: {},
  target: {},
};

const PROMPT = {
  banner: "🖼 Banner photo bhejo (ya image ka link).",
  text: "📝 Text bhejo. Naye paragraph ke liye blank line chhodo.",
  heading: "🔠 Heading ka text bhejo.",
  list: "📋 List ke items bhejo, ek line = ek item.\nCheckbox list me tick ke liye line ke start me [x] likho.",
  quote: "💬 Quote ka text bhejo.",
  expand: "🔽 Expandable ka TITLE bhejo. Uske baad andar text, photo, quote, list waghera jod sakoge.",
  table: "📊 Table bhejo: ek line = ek row, columns ko | se alag karo.\nBy default pehli row header hogi.",
  formula: "➗ LaTeX formula bhejo, jaise:  x^2 + y^2 = z^2",
  media: "🎞 Photos bhejo (kai ek saath bhi chalega) ya image links (http...). Phir ✅ Done dabao.",
  raw: "🧩 Rich HTML bhejo (jaise <details><summary>..</summary>..</details>).",
  buttons:
    "🔘 Kitne buttons chahiye? Number bhejo (1 se 20).\n(Ya seedha ek saath: Naam | https://link ; Naam2 | https://link2, ek line = ek row)",
  target: "🎯 Channel ka username bhejo, jaise @toplexyupdates",
  photo: "🖼 Photo bhejo (ya image ka link), phir ✅ Done dabao.",
};

const HELP =
  "Rich post builder.\n\n" +
  "Neeche menu se ek-ek block jodte jao. Har step ke baad poore message ka preview aata hai. " +
  "Jab ready ho, 🚀 Send dabao.\n\n" +
  "/new - sab saaf, naya post\n/cancel - chal rahe step ko cancel\n/menu - menu dobara dikhao";

// ---------------------------------------------------------------- html helpers

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s) => esc(s).replace(/"/g, "&quot;");
const linesHtml = (t) =>
  t
    .trim()
    .split("\n")
    .map((l) => esc(l.trim()))
    .join("<br/>");

// Raw HTML mode: plain lines ko <p> me, block tags jaise ke taise.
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
  return rows.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c))); // markdown separator row hatao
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

// N buttons ke liye possible layouts (har row me max 4). Chhote N ke saare, bade N ke chune hue.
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
  add(Array(n).fill(1)); // ek row me ek button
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

// layout [2,1] + buttons -> inline keyboard rows (sirf wo buttons jinka naam aur link dono aa chuka)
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
      return "Layout chuno (neeche ka number dabao):\n\n" + layoutGrid(d.layouts);
    case "bname":
      return `Button ${d.i + 1}/${d.n}: NAAM bhejo.`;
    case "blink":
      return `Button ${d.i + 1}/${d.n} (${d.btns[d.i].text}): LINK bhejo (https://...).`;
    default:
      return "Saare buttons ready ✅ Preview dekho, phir ✅ Add dabao.";
  }
}

const isUrl = (s) => /^https?:\/\/\S+$/i.test(s);

// pending -> {html, media?, rows?} ya null
export function renderPending(p) {
  // buttons: layout chunne ke baad har button ke saath preview badalta rehta hai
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
      if (o.kind === "photo") return { html: imgs.join("\n"), media }; // alag-alag single photos
      return { html: `<tg-${o.kind}>${imgs.join("")}</tg-${o.kind}>`, media };
    }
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
    if (!inner.length) inner.push("<p>(khaali: andar ke blocks jodo)</p>");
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
  // sirf buttons ka preview dikhane ke liye placeholder (final send me nahi jaata)
  if (!c.html.trim() && withPending && c.rows.length) c.html = "<p>(buttons ka preview)</p>";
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
  [btn("🔘 Buttons", "m:buttons"), btn("🎯 Target", "m:target")],
  ...(st && st.blocks.length && st.blocks[st.blocks.length - 1].c
    ? [[btn("🔽 Last expandable me aur jodo", "c:reopen")]]
    : []),
  [btn("↩️ Undo", "u"), btn("🗑 Clear", "clr"), btn("🚀 Send", "send")],
];

// Expandable khula ho to ye menu aata hai: blocks andar jaate hain
const containerKb = (st) => [
  [btn("📝 Text", "m:text"), btn("📋 List", "m:list")],
  [btn("💬 Quote", "m:quote"), btn("📊 Table", "m:table")],
  [btn("➗ Formula", "m:formula"), btn("🖼 Photo", "m:photo")],
  [btn("🎞 Slideshow/Collage", "m:media"), btn("🔠 Heading", "m:heading")],
  [btn("➖ Divider", "m:divider"), btn("🧩 Raw HTML", "m:raw")],
  [btn(tick(st.container.open, "Khula (open)"), "c:open"), btn("⬅️ Main msg pe wapas", "c:close")],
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
      out.push([btn("↩️ Wapas", "bb"), cancel]);
      return out;
    }
    if (p.step === "bname" || p.step === "blink") return [[btn("↩️ Wapas", "bb"), cancel]];
    return [[cancel]];
  }
  if (!p.ready) {
    const r = [];
    if (p.type === "media" && p.step === "collect") r.push(btn("✅ Done", "done"));
    r.push(cancel);
    return [r];
  }
  if (p.step === "link") return [[btn("↩️ Link skip", "o:l"), cancel]];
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
    rows.push([btn(tick(o.open, "Khula (open) dikhao"), "o:open")]);
  }
  if (p.type === "buttons") rows.push([btn("↩️ Last button badlo", "bb")]);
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

// slideshow ke photos alag keys me jaate hain, taaki album ke saath-saath aate updates ek doosre ko overwrite na karein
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

// ---------------------------------------------------------------- render (preview + menu)

function statusLine(env, st) {
  return (
    `Blocks: ${st.blocks.length} • Banner: ${st.banner ? "✅" : "—"} • Button rows: ${st.rows.length}\n` +
    `Target: ${st.target || channel(env)}` +
    (st.container ? `\n🔽 Expandable "${st.container.title}": ${st.container.blocks.length} block andar` : "")
  );
}

// Preview + menu bhejta hai. Telegram ne preview reject kiya to error text return karta hai (menu nahi bhejta).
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
  if (st.confirm) kb = [[btn("✅ Haan, bhejo", "yes"), btn("↩️ Wapas", "back")]];
  else if (st.pending) kb = pendingKb(st.pending);
  else if (st.container) kb = containerKb(st);
  else kb = mainKb(st);

  const idle = st.container
    ? "Expandable ke andar block jodo. Main message me wapas jaane ke liye ⬅️ Main msg pe wapas dabao."
    : pl
      ? "Menu se agla block chuno."
      : HELP;
  const auto = st.pending ? pendingNote(st.pending) : null; // buttons flow ka agla sawal
  const head = st.confirm ? `${st.target || channel(env)} me bhejun?` : note || auto || idle;
  const m = await tg(env, "sendMessage", {
    chat_id: chat,
    text: `${head}\n\n${statusLine(env, st)}`,
    reply_markup: { inline_keyboard: kb },
  });
  if (m.result?.message_id) st.ui.push(m.result.message_id);
  await setState(env, st);
  return null;
}

// State badlo, preview bhejo; Telegram reject kare to badlav undo.
async function apply(env, chat, st, mutate, note) {
  const snap = JSON.stringify(st);
  mutate(st);
  const err = await render(env, chat, st, note);
  if (err) {
    const back = JSON.parse(snap);
    await render(env, chat, back, `❌ Telegram ne preview reject kiya:\n${err}\n\n(Badlav undo kar diya.)`);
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

// user ka text current step me consume karo. Error text return karta hai (ya null).
function consumeText(st, text) {
  const p = st.pending;
  const d = p.data;

  if (p.step === "link") {
    if (!/^(https?:\/\/|tg:\/\/|mailto:)\S+$/i.test(text)) return "Link galat hai. https://... wala link bhejo.";
    p.opts.link = text;
    p.step = "ready";
    return null;
  }
  if (p.type === "expand") {
    const title = text.split("\n")[0].trim();
    if (!title) return "Title khaali hai.";
    st.container = { title, open: false, blocks: [] }; // ab blocks andar jaayenge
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
      if (!items.length) return "Koi item nahi mila. Ek line me ek item likho.";
      d.items = items;
      break;
    }
    case "table": {
      const rows = parseTable(text);
      if (!rows.length) return "Table khaali hai.";
      if (Math.max(...rows.map((r) => r.length)) > 20) return "Table me max 20 columns allowed hain.";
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
          // quick format: Naam | link ; Naam2 | link2 (ek line = ek row)
          const rows = parseButtons(text);
          if (!rows.length) return "Format galat hai. Aise likho:\nNaam | https://link ; Naam2 | https://link2";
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
          return "1 se 20 ke beech ek number bhejo (ya seedha: Naam | https://link ; Naam2 | https://link2).";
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
      if (p.step === "blayout") return "Layout chunne ke liye neeche ke number wale buttons dabao.";
      if (p.step === "bname") {
        const name = text.split("\n")[0].trim();
        if (!name || name.length > 64) return "Naam 1 se 64 characters ka hona chahiye.";
        d.btns[d.i] = { text: name };
        p.step = "blink";
        return null;
      }
      if (p.step === "blink") {
        if (!/^(https?:\/\/|tg:\/\/)\S+$/i.test(text)) return "Link galat hai. https://... wala link bhejo.";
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
      if (!/^@[A-Za-z0-9_]{4,}$/.test(text) && !/^-?\d{5,}$/.test(text)) return "Aise bhejo: @channelusername";
      st.target = text;
      st.pending = null;
      return null;
    case "banner":
      if (!isUrl(text)) return "Photo bhejo ya https://... image link.";
      st.banner = { url: text };
      st.pending = null;
      return null;
    default:
      return "Ye step text nahi leta.";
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

const LINK_PROMPT = "🔗 Link bhejo (https://...). Ye poore text pe lagega.";

// ---------------------------------------------------------------- handlers

async function onMessage(env, msg) {
  if (String(msg.from?.id) !== String(env.OWNER_ID)) return; // private bot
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
      return void (await render(env, chat, f, "Naya post shuru. Menu se block chuno."));
    }
    if (cmd === "/cancel") {
      await dropMedia(env);
      st.pending = null;
      st.confirm = false;
      return void (await render(env, chat, st, "Step cancel."));
    }
    return void (await render(env, chat, st, cmd === "/start" ? HELP : undefined));
  }

  // photo
  if (msg.photo) {
    const fid = msg.photo[msg.photo.length - 1].file_id;
    if (p && p.type === "media" && p.step === "collect") {
      await env.STATE.put(mediaKey(msg.message_id), JSON.stringify({ fid }), { expirationTtl: 3600 });
      return; // preview "Done" pe aayega
    }
    if (st.container)
      return void (await render(env, chat, st, "Expandable ke andar photo jodne ke liye pehle 🖼 Photo ya 🎞 Slideshow dabao."));
    // koi bhi aur jagah photo = banner; caption ho to wo text block ban jaata hai
    return void (await apply(
      env,
      chat,
      st,
      (s) => {
        s.banner = { fid };
        if (s.pending && s.pending.type === "banner") s.pending = null;
        if (caption) s.blocks.push({ t: "text", html: renderText(caption) });
      },
      caption ? "Banner set, caption text block ban gaya." : "Banner set ✅"
    ));
  }

  if (!text) return;

  // slideshow: image links collect
  if (p && p.type === "media" && p.step === "collect") {
    const urls = text.split("\n").map((l) => l.trim()).filter(isUrl);
    if (!urls.length) return void (await render(env, chat, st, "Photos ya http... image links bhejo, phir ✅ Done."));
    let i = 0;
    for (const url of urls) await env.STATE.put(mediaKey(msg.message_id, i++), JSON.stringify({ url }), { expirationTtl: 3600 });
    return;
  }

  if (!p) return void (await render(env, chat, st, "Pehle menu se koi option chuno."));

  // text consume (error aaye to state na badlo)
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
  if (String(cb.from?.id) !== String(env.OWNER_ID)) return;
  const chat = cb.message.chat.id;
  await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
  const st = await getState(env);
  const [k, v, w] = (cb.data || "").split(":");

  if (k === "m") {
    if (st.container && ["banner", "expand", "buttons", "target"].includes(v))
      return void (await render(env, chat, st, "Expandable ke andar ye option nahi hota. Pehle ⬅️ Main msg pe wapas dabao."));
    if (v === "divider") {
      return void (await apply(
        env,
        chat,
        st,
        (s) => (s.container ? s.container.blocks : s.blocks).push({ t: "divider", html: "<hr/>" }),
        "Divider jud gaya ✅"
      ));
    }
    return void (await apply(env, chat, st, (s) => startPending(s, v), PROMPT[v]));
  }

  if (k === "bl") {
    const bp = st.pending;
    if (!bp || bp.type !== "buttons" || bp.step !== "blayout")
      return void (await render(env, chat, st, "Ye step ab active nahi hai."));
    const layout = bp.data.layouts[Number(v)];
    if (!layout) return void (await render(env, chat, st, "Galat layout."));
    return void (
      await apply(env, chat, st, (s) => {
        s.pending.data.layout = layout;
        s.pending.step = "bname";
      })
    );
  }

  if (k === "bb") {
    if (!st.pending || st.pending.type !== "buttons") return void (await render(env, chat, st, "Ye step ab active nahi hai."));
    return void (await apply(env, chat, st, (s) => buttonsBack(s.pending)));
  }

  if (k === "o") {
    const wasLink = st.pending && st.pending.step === "link";
    return void (await apply(
      env,
      chat,
      st,
      (s) => toggleOpt(s, v, w),
      st.pending && st.pending.step !== "link" && v === "l" && !st.pending.opts.link ? LINK_PROMPT : wasLink ? "Link skip." : "Preview update ✅"
    ));
  }

  if (k === "done") {
    if (!st.pending || st.pending.type !== "media" || st.pending.step !== "collect")
      return void (await render(env, chat, st, "Ye step ab active nahi hai."));
    const items = await takeMedia(env);
    if (!items.length) return void (await render(env, chat, st, "Abhi koi photo nahi mili. Pehle photos bhejo."));
    return void (await apply(
      env,
      chat,
      st,
      (s) => {
        s.pending.data.imgs = items.slice(0, 50).map((it) => (it.fid ? { fid: it.fid, id: "m" + s.n++ } : { url: it.url }));
        s.pending.ready = true;
        s.pending.step = "ready";
      },
      `${Math.min(items.length, 50)} image mili. Slideshow ya Collage chuno, phir ✅ Add.`
    ));
  }

  if (k === "ok") {
    if (!st.pending || !st.pending.ready) return void (await render(env, chat, st, "Pehle content bhejo."));
    return void (await apply(
      env,
      chat,
      st,
      (s) => {
        const r = renderPending(s.pending);
        if (s.pending.type === "buttons") s.rows.push(...r.rows);
        else (s.container ? s.container.blocks : s.blocks).push({ t: s.pending.type, html: r.html, media: r.media });
        s.pending = null;
      },
      "Jud gaya ✅ Menu se agla block chuno."
    ));
  }

  if (k === "no") {
    await dropMedia(env);
    st.pending = null;
    return void (await render(env, chat, st, "Cancel."));
  }

  if (k === "u") {
    let note = "Kuch undo karne ko nahi hai.";
    if (st.container) {
      if (st.container.blocks.length) note = `Expandable ka last block (${st.container.blocks.pop().t}) hata diya.`;
      else note = "Expandable abhi khaali hai. Poora hatana ho to 🗑 Discard dabao.";
      return void (await render(env, chat, st, note));
    }
    if (st.blocks.length) {
      const b = st.blocks.pop();
      note = `Last block (${b.t}) hata diya.`;
    } else if (st.rows.length) {
      st.rows.pop();
      note = "Last button row hata di.";
    } else if (st.banner) {
      st.banner = null;
      note = "Banner hata diya.";
    }
    return void (await render(env, chat, st, note));
  }

  if (k === "clr") {
    await dropMedia(env);
    const f = freshState(st.target);
    f.ui = st.ui;
    return void (await render(env, chat, f, "Sab saaf."));
  }

  if (k === "c") {
    // band ho chuke last expandable me dobara jodna
    if (v === "reopen") {
      const last = st.blocks[st.blocks.length - 1];
      if (st.container || !last || !last.c) return void (await render(env, chat, st, "Dobara kholne ke liye last block expandable hona chahiye."));
      return void (await apply(
        env,
        chat,
        st,
        (s) => {
          s.container = s.blocks.pop().c;
        },
        `Expandable "${last.c.title}" wapas khula. Andar aur block jodo.`
      ));
    }
    const c = st.container;
    if (!c) return void (await render(env, chat, st, "Koi expandable khula nahi hai."));
    if (v === "open") {
      c.open = !c.open;
      return void (await render(env, chat, st, c.open ? "Ye expandable khula (open) dikhega." : "Ye band rahega, tap karne pe khulega."));
    }
    if (v === "drop") {
      await dropMedia(env);
      st.container = null;
      st.pending = null;
      return void (await render(env, chat, st, "Expandable hata diya."));
    }
    if (v === "close") {
      if (st.pending) return void (await render(env, chat, st, "Pehle chal rahe step ko ✅ Add ya ❌ Cancel karo."));
      if (!c.blocks.length) {
        // khaali expandable post me nahi ja sakta, to hata ke main msg pe wapas
        st.container = null;
        return void (await render(env, chat, st, "Expandable khaali tha, isliye hata diya. Main message pe wapas ✅"));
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
        "Expandable jud gaya ✅ Main message pe wapas. Agla block chuno."
      ));
    }
    return;
  }

  if (k === "send") {
    if (st.container) return void (await render(env, chat, st, "Pehle ⬅️ Main msg pe wapas dabao, phir Send."));
    if (st.pending) return void (await render(env, chat, st, "Pehle chal rahe step ko ✅ Add ya ❌ Cancel karo."));
    if (!payload(st, false)) return void (await render(env, chat, st, "Abhi kuch jodo nahi hai."));
    st.confirm = true;
    return void (await render(env, chat, st));
  }

  if (k === "back") {
    st.confirm = false;
    return void (await render(env, chat, st, "Theek hai."));
  }

  if (k === "yes") {
    const pl = payload(st, false);
    if (!pl) return void (await render(env, chat, st, "Abhi kuch jodo nahi hai."));
    const target = st.target || channel(env);
    const r = await tg(env, "sendRichMessage", { chat_id: target, ...pl });
    if (r.ok) {
      const f = freshState(st.target);
      f.ui = st.ui;
      return void (await render(env, chat, f, `✅ Post ho gaya: ${target}`));
    }
    st.confirm = false;
    return void (
      await render(
        env,
        chat,
        st,
        `❌ Channel me nahi gaya:\n${r.description || "?"}\n\nCheck: bot ${target} me admin hai? Target sahi hai?`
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
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const secret = (env.WEBHOOK_SECRET || "").trim(); // GitHub secret me stray space/newline ho to ignore

    // Ek baar browser me kholo: https://<worker-url>/setup?key=<WEBHOOK_SECRET>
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

    if (req.method === "POST" && url.pathname === "/webhook") {
      if (!secret || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret)
        return new Response("forbidden", { status: 403 });
      const update = await req.json();
      ctx.waitUntil(handle(env, update));
      return new Response("ok"); // hamesha 200, warna Telegram retry karta rahega
    }

    return new Response("rich bot running");
  },
};
