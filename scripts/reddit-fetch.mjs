// Runs on GitHub Actions: reads subreddit feeds and sends the posts to the Worker.
const base = (process.env.WORKER_URL || "").replace(/\/+$/, "");
const key = encodeURIComponent((process.env.WEBHOOK_SECRET || "").trim());
if (!base || !key) throw new Error("WORKER_URL and WEBHOOK_SECRET are required");
const UA = { "User-Agent": "Mozilla/5.0 (compatible; toplexy-rich-bot/1.0)" };

const subs = await (await fetch(`${base}/reddit-subs?key=${key}`)).json();
console.log("watching:", subs);
const out = {};
for (const sub of subs) {
  try {
    const r = await fetch(`https://www.reddit.com/r/${sub}/new.json?limit=25&raw_json=1`, { headers: UA });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    out[sub] = j.data.children.map((c) => c.data).map((d) => ({
      id: d.name || "t3_" + d.id,
      title: d.title || "",
      url: "https://www.reddit.com" + d.permalink,
      author: d.author || "",
      flair: d.link_flair_text || "",
      nsfw: !!d.over_18,
      body: d.selftext || "",
      image: d.post_hint === "image" && /^https:\/\/(i\.redd\.it|preview\.redd\.it|i\.imgur\.com)\//i.test(d.url || "") ? d.url : "",
    }));
    console.log(sub, out[sub].length, "posts");
  } catch (e) {
    console.log(sub, "FAILED:", String(e));
  }
}
if (!Object.keys(out).length) {
  console.log("nothing fetched");
  process.exit(1);
}
const r = await fetch(`${base}/reddit-ingest?key=${key}`, { method: "POST", body: JSON.stringify({ subs: out }) });
console.log("worker:", r.status, await r.text());
