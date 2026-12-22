// Adds sport employers (scripts/data/sportEmployers.ts) to the watch list the daily job reads.
// For each employer not yet on it: finds the hiring system or vacancies page from its website.
//   node scripts/sport-watch.ts                 every employer not yet looked up
//   node scripts/sport-watch.ts --match everton  only names matching
//   node scripts/sport-watch.ts --retry          look again for employers where nothing was found
import { SPORT_EMPLOYERS } from "./data/sportEmployers.ts";
import { adminClient, chunks, must, selectAll } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { isBlockedHost } from "./lib/employerPages.ts";
import { companyKey } from "./lib/normalise.ts";
import { discoverFromWebsite, feedFromUrl, listsJobs, probe } from "./sources/feeds.ts";

loadEnv();
const db = adminClient();
const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const match = arg("--match") ? new RegExp(arg("--match")!, "i") : null;
const retry = process.argv.includes("--retry");

process.on("uncaughtException", (err) => console.warn(`  ignored: ${String(err?.message).slice(0, 120)}`));
process.on("unhandledRejection", (err) => console.warn(`  ignored: ${String(err).slice(0, 120)}`));

type Row = { company_key: string; ats: string; ats_id: string; added_by: string };
const feeds = await selectAll<Row>((from, to) => db.from("employer_feeds").select("company_key,ats,ats_id,added_by").order("id").range(from, to));
const readable = new Set(feeds.filter((f) => f.ats !== "none" && f.added_by === "sport").map((f) => f.company_key));
const tried = new Set(feeds.filter((f) => f.ats === "none" && f.added_by === "sport").map((f) => f.company_key));
const todo = SPORT_EMPLOYERS.filter((e) => (!match || match.test(e.name)) && !readable.has(companyKey(e.name)) && (retry || !tried.has(companyKey(e.name))));
console.log(`Sport watch list: ${SPORT_EMPLOYERS.length} employers, ${readable.size} already watched, ${todo.length} to look up`);

let done = 0;
let found = 0;
// Each employer is a different website, so many can be looked up at once without loading any one site.
for (const group of chunks(todo, 20)) {
  await Promise.all(
    group.map(async (e) => {
      const key = companyKey(e.name);
      const known = e.careers ? feedFromUrl(e.careers) : null;
      let hits: { ats: string; ats_id: string }[] = known ? [known] : [];
      if (e.careers?.startsWith("uksport:")) hits = [{ ats: "uksport", ats_id: e.careers.slice(8) }];
      if (!hits.length && e.careers && /\.xml(\.gz)?$/i.test(e.careers)) hits = [{ ats: "sitemap", ats_id: e.careers }];
      // A vacancies page we were given that lists its jobs is watched as it is (Goodwood's sits on its hiring system's site).
      if (!hits.length && e.careers?.startsWith("https://") && (await listsJobs(e.careers).catch(() => false))) hits = [{ ats: "listing", ats_id: e.careers }];
      if (!hits.length) hits = await discoverFromWebsite(e.domain, { sport: true, start: e.careers }).catch(() => []);
      // Standard board addresses are a guess from the name: only the systems that confirm the
      // company's name are trusted (another firm's board must never be filed under a club).
      if (!hits.length) hits = (await probe(e.name).catch(() => [])).filter((h) => ["greenhouse", "smartrecruiters", "workable"].includes(h.ats));
      // A link to one job on a Teamtailor site stands for the site's whole jobs list.
      // Never a job board or a site whose terms rule out automated reading.
      hits = hits.filter((h) => !/^https?:/.test(h.ats_id) || !isBlockedHost(new URL(h.ats_id).hostname));
      hits = hits.map((h) => (h.ats === "listing" && /^https:\/\/[^/]+\/jobs\/\d/.test(h.ats_id) ? { ...h, ats_id: h.ats_id.replace(/^(https:\/\/[^/]+\/jobs)\/.*$/, "$1") } : h));
      const rows = hits.length
        ? hits.slice(0, 3).map((h) => ({ company_key: key, name: e.name, ats: h.ats, ats_id: h.ats_id, priority: 1, added_by: "sport" }))
        : [{ company_key: key, name: e.name, ats: "none", ats_id: `sport:${key}`, priority: 1, added_by: "sport" }];
      await must(() => db.from("employer_feeds").upsert(rows, { onConflict: "ats,ats_id", ignoreDuplicates: true }));
      // A page already on the watch list (found earlier through an apply link) joins the sport list too.
      for (const h of hits) await must(() => db.from("employer_feeds").update({ priority: 1, added_by: "sport" }).eq("ats", h.ats).eq("ats_id", h.ats_id).select("id"));
      if (hits.length) {
        found++;
        await must(() => db.from("employer_feeds").delete().eq("ats", "none").eq("ats_id", `sport:${key}`).select("id"));
      }
      console.log(`  ${hits.length ? "+" : "-"} ${e.name}: ${hits.map((h) => `${h.ats} ${h.ats_id}`).join(" | ") || "nothing readable found"}`);
    }),
  );
  done += group.length;
  if (done % 100 < 20) console.log(`  ... ${done}/${todo.length} looked up, ${found} with a readable page`);
}
console.log(`Done: ${found} of ${todo.length} have a readable vacancies page or hiring system.`);
