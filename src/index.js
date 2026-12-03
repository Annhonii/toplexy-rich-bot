// Cloudflare Worker: rich message channel poster bot (Telegram Bot API 10.x, sendRichMessage)
// Webhook mode. Draft + banner state KV me rehta hai (binding: STATE).
//
// Env:
//   BOT_TOKEN       (secret)  BotFather token
//   OWNER_ID        (secret)  tumhara numeric Telegram user id
//   WEBHOOK_SECRET  (secret)  random string, sirf A-Z a-z 0-9 _ -
//   CHANNEL         (var)     default @toplexyupdates

export const TEMPLATE = `<b>crDroid 13.1 | Android 17</b>

CMF Phone 1 • Tetris
Date • 29/11/26
<hr/>
<details><summary>🖼️ Screenshots</summary>
Screenshot 1 link
Screenshot 2 link
</details>
<details><summary>📝 Changelog</summary>
• Android 17 base
• Latest security patch
• Bug fixes
</details>
<details><summary>💡 Notes</summary>
• Clean flash recommended
• Backup your data first
</details>
<details><summary>🤝 Credits &amp; Testers</summary>
• Team crDroid
• Testers: @user1, @user2
</details>
<hr/>
👨‍💻 Build by • @yourname
💬 Chat • @yourchat
🔔 Updates • @toplexyupdates

#CrDroid #Vanilla #Unofficial
btn: Download | https://example.com/rom.zip ; Mirror | https://example.com/mirror
btn: PC Guide | https://example.com/guide ; Flasher | https://example.com/flasher
`;

const HELP =
  "Rich post bot ready.\n\n" +
  "1) (optional) Banner photo bhejo, bina caption ke\n" +
  "2) Post ka text bhejo (rich HTML)\n" +
  "3) Preview dekho, phir 'Post karo' dabao\n\n" +
  "Buttons: har line me\n" +
  "btn: Name | https://link ; Name2 | https://link2\n" +
  "(ek line = ek row)\n\n" +
  "Banner link se: banner: https://image-url\n" +
  "Doosre channel me bhejna ho: to: @channelname\n\n" +
  "/template - example text\n" +
  "/cancel - draft hatao";

// Jo lines already block-level HTML hain, unhe <p> me wrap nahi karna.
const BLOCK_RE =
  /^<\/?(details|summary|hr|p|h[1-6]|ul|ol|li|table|tr|td|th|blockquote|figure|img|tg-[a-z-]+)\b/i;

// ---------------------------------------------------------------- helpers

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

export function parseDraft(text, bannerFid = null) {
  const rows = [];
  const body = [];
  let bannerUrl = null;
  let to = null;
  for (const line of text.split("\n")) {
    const s = line.trim();
    const low = s.toLowerCase();
    if (low.startsWith("to:")) {
      to = s.slice(3).trim() || null; // e.g. to: @toplexytest
    } else if (low.startsWith("btn:")) {
      const row = [];
      for (const part of s.slice(4).split(";")) {
        const i = part.lastIndexOf("|");
        if (i > -1) {
          const name = part.slice(0, i).trim();
          const url = part.slice(i + 1).trim();
          if (name && url) row.push({ text: name, url });
        }
      }
      if (row.length) rows.push(row);
    } else if (low.startsWith("banner:")) {
      bannerUrl = s.slice(7).trim() || null;
    } else body.push(line);
  }
  return { html: toHtml(body.join("\n")), rows, banner_url: bannerUrl, banner_fid: bannerFid, to };
}

export function buildPayload(draft) {
  let html = draft.html;
  const rich = {};
  if (draft.banner_fid) {
    html = '<img src="tg://photo?id=banner"/>\n' + html;
    rich.media = [{ id: "banner", media: { type: "photo", media: draft.banner_fid } }];
  } else if (draft.banner_url) {
    html = `<img src="${draft.banner_url}"/>\n` + html;
  }
  rich.html = html;
  const payload = { rich_message: rich };
  if (draft.rows && draft.rows.length) payload.reply_markup = { inline_keyboard: draft.rows };
  return payload;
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

const say = (env, chat, text) => tg(env, "sendMessage", { chat_id: chat, text });

async function getState(env) {
  const raw = await env.STATE.get("state");
  return raw ? JSON.parse(raw) : { banner_fid: null, draft: null };
}
const setState = (env, s) => env.STATE.put("state", JSON.stringify(s), { expirationTtl: 86400 });

// ---------------------------------------------------------------- handlers

async function sendPreview(env, chat, draft) {
  const r = await tg(env, "sendRichMessage", { chat_id: chat, ...buildPayload(draft) });
  if (!r.ok) {
    await say(env, chat, `❌ Telegram error:\n${r.description || "?"}\n\nHTML check karo aur dobara bhejo.`);
    return;
  }
  await tg(env, "sendMessage", {
    chat_id: chat,
    text: `Upar preview hai. ${draft.to || channel(env)} me bhejun?`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "✅ Post karo", callback_data: "post" },
          { text: "❌ Cancel", callback_data: "cancel" },
        ],
      ],
    },
  });
}

const channel = (env) => env.CHANNEL || "@toplexyupdates";

async function onMessage(env, msg) {
  if (String(msg.from?.id) !== String(env.OWNER_ID)) return; // private bot
  const chat = msg.chat.id;
  const text = (msg.text || msg.caption || "").trim();
  const state = await getState(env);

  if (msg.photo) {
    state.banner_fid = msg.photo[msg.photo.length - 1].file_id;
    if (!text) {
      await setState(env, state);
      await say(env, chat, "Banner save ✅ Ab post ka text bhejo.");
      return;
    }
  }

  const cmd = text.startsWith("/") ? text.split(/\s+/)[0].split("@")[0].toLowerCase() : "";
  if (cmd === "/start" || cmd === "/help") {
    await say(env, chat, HELP);
  } else if (cmd === "/template") {
    await say(env, chat, TEMPLATE); // plain text, copy kar sako
  } else if (cmd === "/cancel") {
    await setState(env, { banner_fid: null, draft: null });
    await say(env, chat, "Draft aur banner hata diya.");
  } else if (text) {
    state.draft = parseDraft(text, state.banner_fid);
    await setState(env, state);
    await sendPreview(env, chat, state.draft);
  }
}

async function onCallback(env, cb) {
  if (String(cb.from?.id) !== String(env.OWNER_ID)) return;
  const chat = cb.message.chat.id;
  const answer = (text) => tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text });

  if (cb.data === "cancel") {
    const s = await getState(env);
    s.draft = null;
    await setState(env, s);
    await answer("Cancel");
    return;
  }
  if (cb.data === "post") {
    const s = await getState(env);
    if (!s.draft) {
      await answer("Koi draft nahi hai");
      return;
    }
    const target = s.draft.to || channel(env);
    const r = await tg(env, "sendRichMessage", { chat_id: target, ...buildPayload(s.draft) });
    if (r.ok) {
      await answer("Post ho gaya ✅");
      await setState(env, { banner_fid: null, draft: null });
    } else {
      await answer("Fail ❌");
      await say(
        env,
        chat,
        `❌ Channel me nahi gaya:\n${r.description || "?"}\n\nCheck: bot channel me admin hai? CHANNEL sahi hai?`
      );
    }
  }
}

async function handle(env, update) {
  try {
    if (update.message) await onMessage(env, update.message);
    else if (update.callback_query) await onCallback(env, update.callback_query);
  } catch (e) {
    console.log("handler error", String(e));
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
      if (!secret || key !== secret) {
        // TEMP DEBUG (baad me hata denge): sirf length aur case-check batata hai, secret nahi.
        const hint = !secret
          ? "Worker me WEBHOOK_SECRET set hi nahi hai"
          : `key length ${key.length}, expected ${secret.length}, case-insensitive match: ${
              key.toLowerCase() === secret.toLowerCase() ? "yes (capital/small galat)" : "no"
            }`;
        return new Response("forbidden - " + hint, { status: 403 });
      }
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
