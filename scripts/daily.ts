// Daily data job. Run locally with `npm run daily`, and every morning by GitHub Actions.
// Flags: --retag-only  re-check stored roles without searching any source.
//        --feeds-only  read the employer watch list only (no Reed or Google Jobs searches).
//        (every run re-applies the scope check, tagging, start status and sponsor matching)

import { adminClient, chunks, must, selectAll } from "./lib/db.ts";
import { loadEnv } from "./lib/env.ts";
import { knownRoleIndex } from "./lib/match.ts";
import { embed, roleText } from "./lib/embed.ts";
import { GRAD_EMPLOYERS, KNOWN_FEEDS } from "./data/gradEmployers.ts";
import { lookupCompanies } from "./lib/companies.ts";
import { healthCheck } from "./lib/health.ts";
import { closeReposts } from "./lib/reposts.ts";
import { closeGonePages, GONE_REASON } from "./lib/closedPages.ts";
import { brandKey, prominenceIndex, type CompanyFacts } from "./lib/prominence.ts";
import { isEmployerPage, readJobPage, USER_AGENT } from "./lib/employerPages.ts";
import { discoverFromWebsite, feedFromUrl, newFeedRun, pickSitemap, probe, readFeed } from "./sources/feeds.ts";
import { companyKey, dedupeKey, prettyLocation } from "./lib/normalise.ts";
import { refreshSponsors, sponsorMatcher, type SponsorMatch } from "./lib/sponsors.ts";
import { countryOf, employerFromTitle, findSalary, isBoardName, isEarlyCareer, isEntryOnly, isEntryTitle, isGraduateTitle, isPartTime, isPlacementOrApprenticeship, isSeniorTitle, placesInTitle, roleKind, schemeEnd, startStatus, tagListing, type RoleTags } from "./lib/tags.ts";
import { GOOGLE_JOBS_QUERIES, recoverGoogleJobs, searchGoogleJobs, SWEEP_QUERIES, SWEEP_QUERIES_2, SWEEP_QUERIES_3, SWEEP_QUERIES_4 } from "./sources/googleJobs.ts";
import { reedDetails, searchReed, toListing } from "./sources/reed.ts";
import type { Listing } from "./sources/types.ts";
import { isSportEmployerName } from "./lib/sport.ts";

// A Node networking bug can throw outside any request when a website drops its connection mid-read
// (the request itself then times out). One bad website must not end the whole run.
process.on("uncaughtException", (err) => {
  if (String(err?.stack).includes("undici")) {
    console.warn(`  Ignored a dropped website connection: ${String(err?.message).slice(0, 120)}`);
    return;
  }
  console.error(err);
  process.exit(1);
});

loadEnv();
const db = adminClient();
// Re-check stored roles only: no source searches (so no API calls or Google Jobs cost).
const retagOnly = process.argv.includes("--retag-only");
// Employer feeds only (no Reed or Google Jobs searches): for testing the watch list.
const feedsOnly = process.argv.includes("--feeds-only");
// One-off deep Google Jobs sweep using the remaining prepaid credit, then Google is paused.
const googleSweep = process.argv.includes("--google-sweep");
// A role not seen by any source for this long is treated as closed.
const CLOSE_AFTER_DAYS = 2;
// GitHub stops the job at 330 minutes; the saving, closing and tagging steps need the rest.
const FEEDS_STOP_AFTER_MINUTES = 240;
// With --feeds-only: read just the employers whose name or link matches (FEEDS_MATCH="adidas|carlsberg"),
// to bring a newly added employer in straight away instead of waiting for the morning run.
const FEEDS_MATCH = process.env.FEEDS_MATCH ? new RegExp(process.env.FEEDS_MATCH, "i") : null;
// With --feeds-only: read just the feeds added a given way (FEEDS_ADDED_BY="sport" reads the sport watch list).
const FEEDS_ADDED_BY = process.env.FEEDS_ADDED_BY || null;
// New Reed listings are fetched and saved this many at a time, so progress is never lost.
const REED_BATCH = 250;
// Earliest start users can take; read from settings in main(). Roles starting earlier are
// stored but kept out of the main list.
let earliestStart = "2027-06-01";

type Matcher = (employer: string, location: string | null) => SponsorMatch;
type ExistingRole = { id: number; dedupe_key: string; sources: string[]; locations: string[]; first_seen: string };

const keyOf = (l: Listing) => dedupeKey(l.employer, l.title, l.description);

// How complete and clearly-2027 a listing is: the default "best match" order in All roles.
type QualityInput = { last_seen?: string | null; tags: RoleTags; start_status: string | null; salary_min: number | null; salary_max: number | null; sponsor_status: string | null; description: string | null; expires_at: string | null };
// Well-known employers rank higher in All roles: +5 major, +2 established (tags.prominence).
const PROMINENCE_BONUS = [0, 2, 5];
let prominenceOf: (employer: string) => number = () => 0;
// The year a scheme is taken to start when its listing doesn't say (the assumed visa year).
let defaultStartYear = 2027;
// Tags worked out from more than the listing's text: employer prominence and the scheme's end date.
function withExtras<T extends RoleTags>(tags: T, employer: string, title: string, knownSport = false) {
  const endDate = schemeEnd(tags, defaultStartYear);
  // An entry-level job with no graduate word in its title: the Entry level list, not the main one.
  const rest: T = { ...tags };
  delete rest.entryLevel;
  delete rest.sport;
  // Sport: by the employer's name, or because the role came from a sport employer's page or a sport job site.
  const sport = knownSport || isSportEmployerName(employer);
  return { ...rest, prominence: prominenceOf(employer), ...(endDate ? { endDate } : {}), ...(sport ? { sport: true } : {}), ...(isEntryOnly(title, sport) ? { entryLevel: true } : {}) };
}
function roleQuality(r: QualityInput): number {
  return (
    (PROMINENCE_BONUS[r.tags.prominence ?? 0] ?? 0) -
    // Not confirmed by any source for over a week: below roles that were.
    (r.last_seen && Date.now() - Date.parse(r.last_seen) > 7 * 86_400_000 ? 4 : 0) +
    (r.start_status === "confirmed" ? 3 : r.start_status === "likely" ? 1 : 0) +
    (r.tags.graduateScheme || r.tags.programmeTitle ? 2 : 0) +
    (r.salary_min || r.salary_max ? 1 : 0) +
    (r.sponsor_status === "likely" ? 1 : 0) +
    ((r.description?.length ?? 0) > 500 ? 1 : 0) +
    (r.tags.deadline || r.expires_at ? 1 : 0)
  );
}

function roleRow(l: Listing, match: SponsorMatch, existing: ExistingRole | undefined, now: string) {
  const tags = withExtras({ ...tagListing(l.title, l.description), abroad: countryOf(l.title, l.location) }, l.employer, l.title, !!l.sport);
  const locations = [...new Set([...(existing?.locations ?? []), ...(l.location ? [l.location] : [])])];
  const start_status = startStatus(tags, earliestStart);
  // The source's salary fields, else a salary written in the description ("£35,000 per annum").
  const written = l.salaryMin || l.salaryMax ? null : findSalary(l.description);
  const salary_min = l.salaryMin ?? written?.min ?? null;
  const salary_max = l.salaryMax ?? written?.max ?? null;
  return {
    company_key: companyKey(l.employer),
    quality: roleQuality({ tags, start_status, salary_min, salary_max, sponsor_status: match.status, description: l.description, expires_at: l.expiresAt }),
    dedupe_key: keyOf(l),
    title: l.title,
    employer: l.employer,
    location: locations[0] ?? null,
    locations,
    salary_min,
    salary_max,
    salary_text: l.salaryText,
    contract_type: l.contractType,
    full_time: l.fullTime,
    part_time: isPartTime(l.partTime, l.title),
    description: l.factsOnly ? "" : l.description,
    apply_url: l.applyUrl,
    posted_at: l.postedAt,
    expires_at: l.expiresAt,
    tags,
    kind: roleKind(l.title),
    start_status,
    sponsor_status: match.status,
    sponsor_name: match.name,
    sources: [...new Set([...(existing?.sources ?? []), l.source])],
    first_seen: existing?.first_seen ?? now,
    last_seen: now,
    is_open: true,
  };
}

// Saves listings as roles, merging duplicates (same employer, title and wording) into one
// role with every location. `byKey` is the in-memory index of roles already stored.
// One listing per source id: some employers list the same job once per location, and the
// database rejects a save that touches the same row twice.
const uniqueListings = (listings: Listing[]) => [...new Map(listings.map((l) => [`${l.source}|${l.sourceId}`, l])).values()];

async function saveListings(all: Listing[], match: Matcher, byKey: Map<string, ExistingRole>) {
  const listings = uniqueListings(all);
  const now = new Date().toISOString();
  const rows = new Map<string, ReturnType<typeof roleRow>>();
  for (const l of listings) {
    const key = keyOf(l);
    const row = rows.get(key);
    if (!row) rows.set(key, roleRow(l, match(l.employer, l.location), byKey.get(key), now));
    else if (l.location && !row.locations.includes(l.location)) row.locations.push(l.location);
  }

  const newRoles = [...rows.keys()].filter((k) => !byKey.has(k)).length;
  for (const batch of chunks([...rows.values()], 100)) {
    const saved = await must(() => db.from("roles").upsert(batch, { onConflict: "dedupe_key" }).select("id,dedupe_key"));
    for (const r of saved) {
      const row = rows.get(r.dedupe_key)!;
      byKey.set(r.dedupe_key, { id: r.id, dedupe_key: r.dedupe_key, sources: row.sources, locations: row.locations, first_seen: row.first_seen });
    }
  }

  const links = listings.map((l) => ({
    source: l.source,
    source_id: l.sourceId,
    role_id: byKey.get(keyOf(l))!.id,
    url: l.sourceUrl,
    last_seen: now,
  }));
  for (const batch of chunks(links, 500)) {
    await must(() => db.from("role_sources").upsert(batch, { onConflict: "source,source_id" }));
  }
  return { newRoles, mergedDuplicates: listings.length - rows.size };
}

// Remembers listings that failed the early-career check, so they aren't re-fetched daily.
async function saveExcluded(all: Listing[], reason: string) {
  const listings = uniqueListings(all);
  const now = new Date().toISOString();
  const rows = listings.map((l) => ({ source: l.source, source_id: l.sourceId, reason, last_seen: now }));
  for (const batch of chunks(rows, 500)) {
    await must(() => db.from("excluded_listings").upsert(batch, { onConflict: "source,source_id" }));
  }
}

async function markSeen(source: string, sourceIds: string[]) {
  const now = new Date().toISOString();
  // Small batches: ids can be long web addresses, and a too-long request is rejected.
  for (const batch of chunks(sourceIds, 40)) {
    const linked = await must(() =>
      db.from("role_sources").update({ last_seen: now }).eq("source", source).in("source_id", batch).select("role_id"),
    );
    const roleIds = [...new Set(linked.map((r) => r.role_id))];
    if (roleIds.length) await must(() => db.from("roles").update({ last_seen: now, is_open: true }).in("id", roleIds));
  }
}

async function knownSourceIds(source: string): Promise<Set<string>> {
  const linked = await selectAll<{ source_id: string }>((from, to) =>
    db.from("role_sources").select("source_id").eq("source", source).order("source_id").range(from, to),
  );
  const excluded = await selectAll<{ source_id: string }>((from, to) =>
    db.from("excluded_listings").select("source_id").eq("source", source).order("source_id").range(from, to),
  );
  return new Set([...linked, ...excluded].map((r) => r.source_id));
}

async function pullReed(match: Matcher, byKey: Map<string, ExistingRole>) {
  const linked = await selectAll<{ source_id: string }>((from, to) =>
    db.from("role_sources").select("source_id").eq("source", "reed").order("source_id").range(from, to),
  );
  const linkedIds = new Set(linked.map((r) => r.source_id));
  const knownIds = await knownSourceIds("reed");

  const { results, calls } = await searchReed();
  // A listing ruled out earlier comes back if its title now counts (the rules improve over time).
  const linkedOrOk = (id: number) => !knownIds.has(String(id)) || (!linkedIds.has(String(id)) && isEarlyCareer(results.get(id)!.jobTitle, ""));
  // An entry-level search returns every seniority: only entry-level titles are worth a details call.
  const newIds = [...results.keys()].filter(linkedOrOk).filter((id) => !results.get(id)!.entryOnly || isEntryTitle(results.get(id)!.jobTitle));
  console.log(`Reed: ${results.size} listings found (${calls} searches), ${newIds.length} not seen before`);

  // Clearly senior titles are ruled out from the search result alone, saving a details call each.
  const senior = new Set(newIds.filter((id) => isSeniorTitle(results.get(id)!.jobTitle)));
  await saveExcluded([...senior].map((id) => toListing(results.get(id)!, undefined)), "senior title");
  const toFetch = newIds.filter((id) => !senior.has(id));

  const totals = { found: results.size, searches: calls, new: newIds.length, kept: 0, excluded: senior.size, newRoles: 0, mergedDuplicates: 0, detailsFailed: 0 };
  for (const [i, batch] of chunks(toFetch, REED_BATCH).entries()) {
    const details = await reedDetails(batch);
    // A listing whose details didn't arrive is left for tomorrow's run rather than judged on
    // Reed's short preview text.
    const listings = batch.filter((id) => details.has(id)).map((id) => toListing(results.get(id)!, details.get(id)));
    totals.detailsFailed += batch.length - listings.length;
    // Roles abroad are kept (tagged with their country) for users whose profile asks for them.
    const keep = listings.filter((l) => isEarlyCareer(l.title, l.description, isSportEmployerName(l.employer)));
    const drop = listings.filter((l) => !keep.includes(l));
    const saved = await saveListings(keep, match, byKey);
    await saveExcluded(drop, "not early-career");
    totals.kept += keep.length;
    totals.excluded += drop.length;
    totals.newRoles += saved.newRoles;
    totals.mergedDuplicates += saved.mergedDuplicates;
    console.log(`  batch ${i + 1}/${Math.ceil(toFetch.length / REED_BATCH)}: kept ${keep.length}, excluded ${drop.length}`);
  }

  await markSeen("reed", [...results.keys()].map(String).filter((id) => linkedIds.has(id)));
  ranSources.add("reed");
  return totals;
}

// Cross-check sources (Google Jobs) have no description, so they're matched to known roles
// by employer + title. Matches are credited to the existing role; anything new joins the feed.
async function saveCrossCheck(source: string, all: Listing[], match: Matcher, byKey: Map<string, ExistingRole>) {
  const listings = uniqueListings(all);
  const roles = await selectAll<{ id: number; employer: string; title: string; sources: string[]; location: string | null; locations: string[] }>((from, to) =>
    db.from("roles").select("id,employer,title,sources,location,locations").eq("is_open", true).order("id").range(from, to),
  );
  const findRole = knownRoleIndex(roles);
  const sourcesById = new Map(roles.map((r) => [r.id, r.sources]));
  const now = new Date().toISOString();

  const links: { source: string; source_id: string; role_id: number; url: string | null; last_seen: string }[] = [];
  const unmatched: Listing[] = [];
  const senior: Listing[] = [];
  const withText = new Map<number, Listing>();
  const newTowns = new Map<number, Set<string>>();
  const rolesById = new Map(roles.map((r) => [r.id, r]));
  const notWanted: Listing[] = [];
  // Roles known only from Google Jobs that the employer's own site now confirms.
  const ownWords = new Map<number, Listing>();
  for (const l of listings) {
    if (isPlacementOrApprenticeship(l.title)) {
      notWanted.push(l);
      continue;
    }
    const roleId = findRole(l.employer, l.title);
    if (roleId) {
      links.push({ source: l.source, source_id: l.sourceId, role_id: roleId, url: l.sourceUrl, last_seen: now });
      if (l.location && !rolesById.get(roleId)!.locations.includes(l.location)) newTowns.set(roleId, (newTowns.get(roleId) ?? new Set()).add(l.location));
      if (l.description.length > 150 && !l.factsOnly) withText.set(roleId, l);
      if (source === "employer" && rolesById.get(roleId)!.sources.every((x) => x === "google_jobs")) ownWords.set(roleId, l);
    } else if (isSeniorTitle(l.title)) senior.push(l);
    else unmatched.push(l);
  }
  // A known role that has no description yet takes this source's full text.
  let described = 0;
  for (const ids of chunks([...withText.keys()], 200)) {
    const empty = (await must(() =>
      db.from("roles").select("id,title,employer,location,salary_min,salary_max,expires_at,contract_type,sponsor_status").in("id", ids).or("description.is.null,description.eq."),
    )) as DescribeRow[];
    for (const r of empty) {
      const l = withText.get(r.id)!;
      await applyDescription(r, { description: l.description, salaryMin: l.salaryMin, salaryMax: l.salaryMax, deadline: l.expiresAt, employmentType: l.contractType });
      described++;
    }
  }

  for (const batch of chunks(links, 500)) {
    await must(() => db.from("role_sources").upsert(batch, { onConflict: "source,source_id" }));
  }
  // Google's copy of a role is often reworded and links to a repost site: once the employer's
  // own site confirms the role, it takes the employer's title and link.
  for (const [id, l] of ownWords) await must(() => db.from("roles").update({ title: l.title, apply_url: l.applyUrl }).eq("id", id).select("id"));
  // Add the source to each matched role, grouping roles that end up with the same list.
  const groups = new Map<string, number[]>();
  for (const id of new Set(links.map((l) => l.role_id))) {
    const key = JSON.stringify([...new Set([...(sourcesById.get(id) ?? []), source])].sort());
    groups.set(key, [...(groups.get(key) ?? []), id]);
  }
  for (const [key, ids] of groups) {
    for (const batch of chunks(ids, 200)) {
      await must(() => db.from("roles").update({ sources: JSON.parse(key), last_seen: now, is_open: true }).in("id", batch));
    }
  }

  // The same job in another town: keep every town on the one role, so location filters find it.
  for (const [id, towns] of newTowns) {
    const r = rolesById.get(id)!;
    const locations = [...r.locations, ...towns];
    await must(() => db.from("roles").update({ locations, location: r.location ?? locations[0] }).eq("id", id));
  }

  await saveExcluded(senior, "senior title");
  await saveExcluded(notWanted, "placement or apprenticeship");
  const saved = await saveListings(unmatched, match, byKey);
  return { found: listings.length, matchedExisting: links.length, described, newRoles: saved.newRoles, excluded: senior.length };
}

// Adds a meaning-embedding to main-list roles that don't have one yet (for For you).
async function embedNewRoles(): Promise<number> {
  const roles = await selectAll<{ id: number; title: string; description: string | null }>((from, to) =>
    db.from("roles").select("id,title,description").eq("is_open", true).eq("kind", "job").eq("part_time", false)
      .in("start_status", ["confirmed", "likely"]).is("embedding", null).order("id").range(from, to),
  );
  for (const batch of chunks(roles, 32)) {
    const vectors = await embed(batch.map((r) => roleText(r.title, r.description)));
    for (const [i, r] of batch.entries()) {
      await must(() => db.from("roles").update({ embedding: `[${vectors[i].join(",")}]` }).eq("id", r.id));
    }
  }
  return roles.length;
}

async function setting<T>(key: string, fallback: T): Promise<T> {
  const { data } = await db.from("settings").select("value").eq("key", key).maybeSingle();
  return (data?.value as T) ?? fallback;
}

// Sources that ran successfully this morning. A role only counts as gone when every source
// that lists it ran and didn't see it; a paused or failed source never closes roles. Anything
// unseen for 60 days closes regardless.
// Roles found only by Google Jobs can't be re-checked while Google is paused, and most are copies
// on repost sites. After 14 days unseen they close too when either the employer's own site is
// read every day and doesn't list them, or the employer isn't a well-known one (nothing to check
// them against). Kept: roles stating a closing date that hasn't passed, and well-known employers
// whose own site we can't read yet (shown as "not re-checked"). Found again, a role reopens.
const GOOGLE_ONLY_CLOSE_AFTER_DAYS = 14;
const ranSources = new Set<string>();
// Employer feeds read successfully this run, as the start of their listings' ids ("sitemap:<address>:").
const feedsReadOk = new Set<string>();
let safetyStop: string | null = null;

async function closeStaleRoles(): Promise<number> {
  const cutoff = new Date(Date.now() - CLOSE_AFTER_DAYS * 86_400_000).toISOString();
  const longGone = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const today = new Date().toISOString().slice(0, 10);
  const candidates = await selectAll<{ id: number; sources: string[]; last_seen: string; expires_at: string | null; company_key: string | null; tags: { deadline?: string | null; prominence?: number } | null }>((from, to) =>
    db.from("roles").select("id,sources,last_seen,expires_at,company_key,tags").eq("is_open", true).lt("last_seen", cutoff).order("id").range(from, to),
  );
  // Employers whose own careers site is being read successfully and has roles on it.
  const working = new Set<string>();
  for (const f of await selectAll<{ company_key: string; last_found: number | null }>((from, to) =>
    db.from("employer_feeds").select("company_key,last_found").neq("ats", "none").eq("last_status", "ok").gt("last_found", 0).order("id").range(from, to),
  )) {
    working.add(f.company_key);
    working.add(brandKey(f.company_key));
  }
  const checkable = (key: string | null) => !!key && (working.has(key) || working.has(brandKey(key)));
  const googleGone = new Date(Date.now() - GOOGLE_ONLY_CLOSE_AFTER_DAYS * 86_400_000).toISOString();
  const unseenGoogleOnly = (r: (typeof candidates)[number]) =>
    r.last_seen < googleGone && r.sources.every((s) => s === "google_jobs") && !((r.tags?.deadline ?? r.expires_at ?? "") >= today) &&
    (checkable(r.company_key) || (r.tags?.prominence ?? 0) === 0);
  const agedOut = candidates.filter((r) => r.last_seen < longGone || unseenGoogleOnly(r)).map((r) => r.id);
  const aged = new Set(agedOut);
  const staleIds = candidates.filter((r) => !aged.has(r.id) && r.sources.every((src) => ranSources.has(src))).map((r) => r.id);
  // The employer's own site is the authority on its roles. While Google Jobs is paused, a copy it
  // found weeks ago can't be re-checked, and used to keep a role open for 60 days after the
  // employer took it down (adidas's 2027 graduate roles, Nov 2026). So a role also closes when
  // every employer page behind it belongs to a feed that was read today and no longer lists it.
  if (!ranSources.has("google_jobs") && feedsReadOk.size) {
    const waiting = candidates.filter((r) => !aged.has(r.id) && r.sources.includes("employer") && r.sources.includes("google_jobs") && r.sources.every((src) => src === "google_jobs" || ranSources.has(src)));
    const pages = new Map<number, string[]>();
    for (const batch of chunks(waiting.map((r) => r.id), 100)) {
      const links = await must<{ role_id: number; source_id: string }[]>(() => db.from("role_sources").select("role_id,source_id").eq("source", "employer").in("role_id", batch));
      for (const l of links) pages.set(l.role_id, [...(pages.get(l.role_id) ?? []), l.source_id]);
    }
    const prefixes = [...feedsReadOk];
    const dropped = waiting.filter((r) => (pages.get(r.id) ?? []).length > 0 && pages.get(r.id)!.every((id) => prefixes.some((p) => id.startsWith(p)))).map((r) => r.id);
    if (dropped.length) console.log(`Taken down by the employer (Google copy not re-checked): ${dropped.length} roles closed`);
    staleIds.push(...dropped);
  }
  // Safety net: never close more than 30% of open roles in one morning; that means something
  // upstream failed, not that the market vanished. Logged so the Coverage page shows it.
  const { count: openCount } = await db.from("roles").select("id", { count: "exact", head: true }).eq("is_open", true);
  if (openCount && staleIds.length > openCount * 0.3) {
    console.error(`SAFETY STOP: would close ${staleIds.length} of ${openCount} open roles; closing none`);
    safetyStop = `Would have closed ${staleIds.length} of ${openCount} open roles, so none were closed. A source probably failed.`;
    staleIds.length = 0;
  }
  const stale = [...staleIds, ...agedOut];
  for (const batch of chunks(stale, 200)) await must(() => db.from("roles").update({ is_open: false }).in("id", batch));
  const expired = await must(() => db.from("roles").update({ is_open: false }).eq("is_open", true).lt("expires_at", today).select("id"));
  // The listing's own stated closing date counts too (boards sometimes keep roles up longer).
  const pastDeadline = await must(() => db.from("roles").update({ is_open: false }).eq("is_open", true).lt("tags->>deadline", today).select("id"));
  return stale.length + expired.length + pastDeadline.length;
}

// The database stores JSON with its keys reordered, so compare with keys sorted.
function sameJson(a: unknown, b: unknown): boolean {
  const sorted = (v: unknown): unknown =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => x.localeCompare(y)).map(([k, val]) => [k, sorted(val)]))
      : v;
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

// Re-applies the early-career check, tagging and sponsor matching to open roles. Roles that
// no longer pass the check are removed and remembered as excluded; only changed rows are written.
async function retag(match: Matcher) {
  type Row = { id: number; title: string; employer: string; location: string | null; description: string | null; tags: unknown; sponsor_status: string | null; sponsor_name: string | null; kind: string; start_status: string | null; locations: string[]; company_key: string | null; quality: number; salary_min: number | null; salary_max: number | null; expires_at: string | null; part_time: boolean; last_seen: string };
  const roles = await selectAll<Row>((from, to) =>
    db.from("roles").select("id,title,employer,location,locations,description,tags,sponsor_status,sponsor_name,kind,start_status,company_key,quality,salary_min,salary_max,expires_at,part_time,last_seen").eq("is_open", true).order("id").range(from, to),
  );

  const outOfScope = roles.filter((r) => isPlacementOrApprenticeship(r.title) || (r.description ? !isEarlyCareer(r.title, r.description, !!(r.tags as RoleTags | null)?.sport || isSportEmployerName(r.employer)) : isSeniorTitle(r.title)));
  const removeIds = outOfScope.map((r) => r.id);
  for (const batch of chunks(removeIds, 200)) {
    const links = await must(() => db.from("role_sources").select("source,source_id").in("role_id", batch));
    const now = new Date().toISOString();
    const excluded = links.map((l) => ({ ...l, reason: "not early-career", last_seen: now }));
    if (excluded.length) await must(() => db.from("excluded_listings").upsert(excluded, { onConflict: "source,source_id" }));
    await must(() => db.from("roles").delete().in("id", batch));
  }

  const removed = new Set(removeIds);
  const pending: { r: Row; next: { quality: number; company_key: string; kind: string } & Record<string, unknown> }[] = [];
  for (const r of roles) {
    if (removed.has(r.id)) continue;
    // A job board listed as the employer: use the real employer named in the title, if any.
    const employer = isBoardName(r.employer) ? (employerFromTitle(r.title) ?? r.employer) : r.employer;
    const tags = withExtras({ ...tagListing(r.title, r.description ?? ""), abroad: countryOf(r.title, r.location) }, employer, r.title, !!(r.tags as RoleTags | null)?.sport);
    const m = match(employer, r.location);
    const start_status = startStatus(tags, earliestStart);
    const written = r.salary_min || r.salary_max ? null : findSalary(r.description ?? "");
    const salary_min = r.salary_min ?? written?.min ?? null;
    const salary_max = r.salary_max ?? written?.max ?? null;
    const titlePlaces = r.location || r.locations.length ? [] : placesInTitle(r.title);
    const next = {
      tags,
      salary_min,
      salary_max,
      sponsor_status: m.status,
      sponsor_name: m.name,
      kind: roleKind(r.title),
      start_status,
      // No place from any source: take the cities the title names ("... | Manchester & London").
      location: prettyLocation(r.location) ?? titlePlaces[0] ?? null,
      locations: [...new Set([...r.locations.map((l) => prettyLocation(l) ?? l), ...titlePlaces])],
      company_key: companyKey(employer),
      employer,
      quality: roleQuality({ ...r, tags, start_status, salary_min, salary_max, sponsor_status: m.status }),
      part_time: isPartTime(r.part_time, r.title),
    };
    pending.push({ r, next });
  }

  // One employer's scheme posted in many versions (BDO has 20) shouldn't fill the top of the list:
  // an employer's best two roles keep their score, the next two lose a point, and so on (at most 3).
  const byEmployer = new Map<string, typeof pending>();
  for (const p of pending) {
    const k = `${p.next.company_key}|${p.next.kind}`;
    byEmployer.set(k, [...(byEmployer.get(k) ?? []), p]);
  }
  for (const group of byEmployer.values()) {
    group.sort((a, b) => b.next.quality - a.next.quality || a.r.id - b.r.id);
    group.forEach((p, i) => (p.next.quality -= Math.min(3, Math.floor(i / 2))));
  }

  let changed = 0;
  const writes: { id: number; next: Record<string, unknown> }[] = [];
  for (const { r, next } of pending) {
    const current = { part_time: r.part_time, salary_min: r.salary_min, salary_max: r.salary_max, employer: r.employer, tags: r.tags, sponsor_status: r.sponsor_status, sponsor_name: r.sponsor_name, kind: r.kind, start_status: r.start_status, location: r.location, locations: r.locations, company_key: r.company_key, quality: r.quality };
    if (sameJson(next, current)) continue;
    writes.push({ id: r.id, next });
    changed++;
  }
  // Eight at a time: one by one, a rule change that touches every role took over an hour.
  for (const batch of chunks(writes, 8)) await Promise.all(batch.map((w) => must(() => db.from("roles").update(w.next).eq("id", w.id))));
  return { removedOutOfScope: removeIds.length, updated: changed };
}

type DescribeRow = { id: number; title: string; employer: string; location?: string | null; salary_min: number | null; salary_max: number | null; expires_at: string | null; contract_type: string | null; sponsor_status: string | null };
type Details = { description: string; salaryMin: number | null; salaryMax: number | null; deadline: string | null; employmentType: string | null };

// Gives a role its full description (from an employer page or feed) and re-tags it.
async function applyDescription(r: DescribeRow, d: Details) {
  const tags = withExtras({ ...tagListing(r.title, d.description), abroad: countryOf(r.title, r.location ?? null) }, r.employer, r.title);
  const start_status = startStatus(tags, earliestStart);
  const written = findSalary(d.description);
  const salary_min = r.salary_min ?? d.salaryMin ?? written?.min ?? null;
  const salary_max = r.salary_max ?? d.salaryMax ?? written?.max ?? null;
  const expires_at = r.expires_at ?? d.deadline ?? tags.deadline;
  await must(() =>
    db.from("roles").update({
      description: d.description, tags, start_status, salary_min, salary_max, expires_at,
      contract_type: r.contract_type ?? d.employmentType?.toLowerCase().replace(/_/g, " ") ?? null,
      quality: roleQuality({ tags, start_status, salary_min, salary_max, sponsor_status: r.sponsor_status, description: d.description, expires_at }),
      details_checked_at: new Date().toISOString(),
    }).eq("id", r.id),
  );
}

// Listings without a description (mostly from Google Jobs): read the employer's own job page
// for the full text, then re-tag it (start date, deadline, degree...). Retried weekly.
const pageLogos = new Map<string, string>();
async function fillMissingDetails(limit = 400) {
  type Row = DescribeRow & { employer: string; apply_url: string | null };
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const roles = (await must(() =>
    db.from("roles").select("id,title,location,employer,apply_url,salary_min,salary_max,expires_at,contract_type,sponsor_status")
      .eq("is_open", true).eq("kind", "job").eq("part_time", false).in("start_status", ["confirmed", "likely", "unknown"])
      .or("description.is.null,description.eq.").or(`details_checked_at.is.null,details_checked_at.lt.${weekAgo}`)
      .order("quality", { ascending: false }).limit(limit),
  )) as Row[];
  let filled = 0;
  for (const r of roles) {
    const links = await must(() => db.from("role_sources").select("url").eq("role_id", r.id));
    const urls = [...new Set([...links.map((l) => l.url as string | null), r.apply_url])].filter((u): u is string => !!u && isEmployerPage(u, r.employer));
    let page = null;
    for (const url of urls) {
      page = await readJobPage(url);
      if (page) break;
    }
    if (page) {
      await applyDescription(r, page);
      if (page.logo) pageLogos.set(companyKey(r.employer), page.logo);
      filled++;
    } else {
      await must(() => db.from("roles").update({ details_checked_at: new Date().toISOString() }).eq("id", r.id));
    }
  }
  return { checked: roles.length, filled };
}

// A graduate role whose listing gives no start date counts as a likely 2027 start when the
// same employer's other graduate roles are for 2027 (e.g. Asda's six graduate programmes).
async function inferSiblingStarts() {
  const roles = await selectAll<{ id: number; title: string; company_key: string | null; start_status: string; quality: number }>((from, to) =>
    db.from("roles").select("id,title,company_key,start_status,quality").eq("is_open", true).eq("kind", "job").eq("part_time", false)
      .in("start_status", ["confirmed", "likely", "unknown"]).ilike("title", "%grad%").order("id").range(from, to),
  );
  const with2027 = new Set(roles.filter((r) => r.start_status !== "unknown" && r.company_key).map((r) => r.company_key));
  const upgrade = roles.filter((r) => r.start_status === "unknown" && with2027.has(r.company_key) && isGraduateTitle(r.title) && !/\b(temp|temporary|interviewing now|immediate)\b/i.test(r.title));
  for (const r of upgrade) {
    await must(() => db.from("roles").update({ start_status: "likely", quality: r.quality + 1 }).eq("id", r.id));
  }
  return upgrade.length;
}

// Company facts and logos for employers with open roles; looked up once, refreshed monthly.
async function refreshCompanies(limit = 1500) {
  const roles = await selectAll<{ company_key: string | null; employer: string }>((from, to) =>
    db.from("roles").select("company_key,employer").eq("is_open", true).not("company_key", "is", null).order("id").range(from, to),
  );
  const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const known = await selectAll<{ key: string; logo_url: string | null }>((from, to) =>
    db.from("companies").select("key,logo_url").gte("checked_at", monthAgo).order("key").range(from, to),
  );
  const fresh = new Map(known.map((k) => [k.key, k.logo_url]));
  const todo = new Map<string, string>();
  for (const r of roles) if (r.company_key && !fresh.has(r.company_key) && !todo.has(r.company_key)) todo.set(r.company_key, r.employer);
  const names = [...todo].slice(0, limit);
  let found = 0;
  for (const batch of chunks(names, 100)) {
    const rows = await lookupCompanies(new Map(batch));
    for (const row of rows) {
      row.logo_url ??= pageLogos.get(row.key) ?? null;
      if (row.wikidata_id) found++;
    }
    await must(() => db.from("companies").upsert(rows, { onConflict: "key" }));
  }
  // Logos found on employers' own job pages fill gaps for companies already stored.
  for (const [key, logo] of pageLogos) {
    if (fresh.has(key) && !fresh.get(key)) await must(() => db.from("companies").update({ logo_url: logo }).eq("key", key));
  }
  return { lookedUp: names.length, found };
}

// ---------- employer watch list ----------

type FeedRow = { id: number; company_key: string; name: string; ats: string; ats_id: string; added_by?: string; priority: number; last_checked: string | null; last_found: number | null; created_at: string };
const seedKeys = new Set(GRAD_EMPLOYERS.map(companyKey));

// Grows the watch list for free: hiring systems seen in apply links (the coverage loop),
// careers-site sitemaps of employers' own job pages, and standard board addresses for the
// seed list of big graduate employers.
async function discoverFeeds(probeLimit = 200, sitemapLimit = 40) {
  const feeds = await selectAll<FeedRow>((from, to) => db.from("employer_feeds").select("*").order("id").range(from, to));
  const have = new Set(feeds.map((f) => `${f.ats}|${f.ats_id}`));
  // Sorted for good once a feed finds roles. An employer we found nothing useful for is tried
  // again every 30 days: its site may have changed, or an earlier look may have just failed.
  const monthBack = new Date(Date.now() - 30 * 86_400_000).toISOString();
  // Discovery learned to follow careers pages to vacancy lists on 13 Nov 2026: an employer
  // written off before then gets another look now rather than in a month.
  const DISCOVERY_IMPROVED = "2026-11-13T12:00:00.000Z";
  const retryBefore = monthBack > DISCOVERY_IMPROVED ? monthBack : DISCOVERY_IMPROVED;
  const watched = new Set(feeds.filter((f) => (f.ats !== "none" && (f.last_found ?? 0) > 0) || (f.ats === "none" && (f.last_checked ?? f.created_at) >= retryBefore)).map((f) => f.company_key));
  const added: Record<string, unknown>[] = [];
  const add = (row: { company_key: string; name: string; ats: string; ats_id: string; added_by: string }) => {
    const k = `${row.ats}|${row.ats_id}`;
    if (have.has(k)) return;
    have.add(k);
    watched.add(row.company_key);
    added.push({ ...row, priority: seedKeys.has(row.company_key) ? 1 : 2 });
  };

  // 0. Hiring systems checked by hand for big employers.
  for (const k of KNOWN_FEEDS) add({ company_key: companyKey(k.name), name: k.name, ats: k.ats, ats_id: k.ats_id, added_by: "seed" });
  // A feed first met through an apply link carries whatever the advert called the employer
  // ("LLOYDS BANK PLC", "Capgemini Invent"). The hand-checked list knows the proper name.
  for (const k of KNOWN_FEEDS) {
    const row = feeds.find((f) => f.ats === k.ats && f.ats_id === k.ats_id);
    if (row && row.name !== k.name) {
      await must(() => db.from("employer_feeds").update({ name: k.name, company_key: companyKey(k.name) }).eq("id", row.id).select("id"));
      row.name = k.name;
      row.company_key = companyKey(k.name);
    }
  }

  // 1. Apply links on roles we already have.
  const roles = await selectAll<{ id: number; employer: string; company_key: string | null }>((from, to) =>
    db.from("roles").select("id,employer,company_key").eq("is_open", true).order("id").range(from, to),
  );
  const byId = new Map(roles.map((r) => [r.id, r]));
  const links = await selectAll<{ role_id: number; url: string | null }>((from, to) =>
    db.from("role_sources").select("role_id,url").neq("source", "employer").order("role_id").range(from, to),
  );
  const ownSites = new Map<string, { origin: string; role: { employer: string; company_key: string | null } }>();
  for (const l of links) {
    const role = byId.get(l.role_id);
    if (!role || !l.url) continue;
    const key = role.company_key ?? companyKey(role.employer);
    const feed = feedFromUrl(l.url);
    if (feed) add({ company_key: key, name: role.employer, ...feed, added_by: "apply_link" });
    else if (isEmployerPage(l.url, role.employer) && !watched.has(key)) ownSites.set(key, { origin: new URL(l.url).origin, role });
  }

  // 2. Employers' own careers sites: the sitemap listed in robots.txt.
  let sitemaps = 0;
  for (const [key, { origin, role }] of [...ownSites].slice(0, sitemapLimit)) {
    if (watched.has(key)) continue;
    try {
      const res = await fetch(`${origin}/robots.txt`, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(15_000) });
      const text = res.ok ? await res.text() : "";
      const maps = [...text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
      const pick = pickSitemap(maps, origin);
      if (pick) {
        add({ company_key: key, name: role.employer, ats: "sitemap", ats_id: pick, added_by: "apply_link" });
        sitemaps++;
      }
    } catch {
      // unreachable site: tried again another day
    }
  }

  for (const batch of chunks(added.splice(0), 200)) await must(() => db.from("employer_feeds").upsert(batch, { onConflict: "ats,ats_id", ignoreDuplicates: true }));

  // 3. Seed employers not yet checked: their own careers site (via the website on Wikidata)
  //    and the standard board addresses, six employers at a time, saved as we go.
  // Big graduate employers first, then employers whose main-list roles have no description
  // (found only via job boards), most roles first: their own careers site has the full text.
  const undescribed = await selectAll<{ employer: string }>((from, to) =>
    db.from("roles").select("employer").eq("is_open", true).eq("kind", "job").in("start_status", ["confirmed", "likely"])
      .or("description.is.null,description.eq.").order("id").range(from, to),
  );
  const counts = new Map<string, number>();
  for (const r of undescribed) if (!isBoardName(r.employer)) counts.set(r.employer, (counts.get(r.employer) ?? 0) + 1);
  const busiest = [...counts].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const todo = [...new Set([...GRAD_EMPLOYERS, ...busiest])].filter((name) => !watched.has(companyKey(name))).slice(0, probeLimit);
  const known = new Map(
    (await selectAll<{ key: string; domain: string | null }>((from, to) => db.from("companies").select("key,domain").order("key").range(from, to))).map((c) => [c.key, c.domain]),
  );
  const missing = todo.filter((n) => !known.has(companyKey(n)));
  for (const batch of chunks(missing, 50)) {
    const rows = await lookupCompanies(new Map(batch.map((n) => [companyKey(n), n])));
    await must(() => db.from("companies").upsert(rows, { onConflict: "key" }));
    for (const r of rows) known.set(r.key, r.domain);
  }
  let probed = 0;
  let found = 0;
  for (const group of chunks(todo, 6)) {
    await Promise.all(
      group.map(async (name) => {
        const key = companyKey(name);
        const domain = known.get(key);
        const [boards, site] = await Promise.all([probe(name), domain ? discoverFromWebsite(domain) : Promise.resolve([])]);
        const hits = [...site, ...boards];
        // The "none" row also records when this employer was last looked for.
        add({ company_key: key, name, ats: "none", ats_id: key, added_by: "probe" });
        await must(() => db.from("employer_feeds").update({ last_checked: new Date().toISOString() }).eq("ats", "none").eq("company_key", key));
        if (hits.length) found++;
        for (const h of hits) add({ company_key: key, name, ...h, added_by: site.includes(h) ? "website" : "probe" });
      }),
    );
    probed += group.length;
    for (const batch of chunks(added.splice(0), 200)) await must(() => db.from("employer_feeds").upsert(batch, { onConflict: "ats,ats_id", ignoreDuplicates: true }));
    console.log(`  watch list: checked ${probed}/${todo.length} seed employers, ${found} with a readable careers system`);
  }
  return { sitemaps, probed, found };
}

// Reads every feed on the watch list (daily, so roles that disappear are closed on time).
async function pullEmployerFeeds(match: Matcher, byKey: Map<string, ExistingRole>) {
  const feeds = await selectAll<FeedRow>((from, to) =>
    // Main graduate employers first, then whichever were read longest ago, so a day that runs out
    // of time picks up where the last one stopped instead of always missing the same employers.
    db.from("employer_feeds").select("*").neq("ats", "none").order("priority").order("last_checked", { nullsFirst: true }).order("id").range(from, to),
  );
  const known = new Set(
    (await selectAll<{ source_id: string }>((from, to) => db.from("role_sources").select("source_id").eq("source", "employer").order("source_id").range(from, to))).map((r) => r.source_id),
  );
  // Pages recently ruled out (abroad, not early-career, no job data) wait 30 days before another
  // look, so the daily reading allowance goes on pages not yet read. Rows marked "recheck" were
  // ruled out by a rule that has since been corrected, so they are read again straight away.
  const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const skip = new Set(
    (await selectAll<{ source_id: string }>((from, to) => db.from("excluded_listings").select("source_id").eq("source", "employer").or("source_id.like.sitemap:%,source_id.like.listing:%").neq("reason", "recheck").gte("last_seen", monthAgo).order("source_id").range(from, to))).map((r) => r.source_id),
  );
  // Stored pages that have since gone (404): their sitemap entry no longer keeps the role open.
  const closed = new Set(
    (await selectAll<{ source_id: string }>((from, to) => db.from("excluded_listings").select("source_id").eq("source", "employer").eq("reason", GONE_REASON).order("source_id").range(from, to))).map((r) => r.source_id),
  );
  const run = newFeedRun(known, skip, 2500, closed, 1500);
  const alive = (id: string) => !closed.has(id) && !run.gone.has(id);
  const listings: Listing[] = [];
  let ok = 0;
  let failed = 0;
  let notReached = 0;
  const chosen = feeds.filter((x) => (!FEEDS_MATCH || FEEDS_MATCH.test(`${x.name} ${x.ats_id}`)) && (!FEEDS_ADDED_BY || x.added_by === FEEDS_ADDED_BY));
  for (const f of chosen) {
    // Out of time: stop reading so what's been read gets saved and the closing steps still run.
    // Feeds not reached keep their roles open, the same as one that couldn't be read.
    if (process.uptime() / 60 > FEEDS_STOP_AFTER_MINUTES) {
      notReached++;
      const prefix = `${f.ats}:${f.ats_id}:`;
      await markSeen("employer", [...known].filter((id) => id.startsWith(prefix) && alive(id)));
      continue;
    }
    // One employer's site answering with something unexpected mustn't stop the other feeds.
    const before = run.stillListed.size;
    const found = await readFeed(f, run).catch((err) => {
      console.warn(`  ${f.name} (${f.ats}) failed: ${String(err).slice(0, 120)}`);
      return null;
    });
    const stored = run.stillListed.size - before;
    await must(() =>
      db.from("employer_feeds").update({ last_checked: new Date().toISOString(), last_status: found ? "ok" : "unreachable", last_found: (found?.length ?? 0) + stored }).eq("id", f.id),
    );
    if (!found) {
      failed++;
      // A feed that couldn't be read today keeps its roles open rather than closing them.
      const prefix = `${f.ats}:${f.ats_id}:`;
      await markSeen("employer", [...known].filter((id) => id.startsWith(prefix) && alive(id)));
      continue;
    }
    ok++;
    feedsReadOk.add(`${f.ats}:${f.ats_id}:`);
    // Same test the morning re-check applies, so nothing is saved one minute and deleted the next.
    for (const l of found) {
      if (!isSeniorTitle(l.title) && (!l.description || isEarlyCareer(l.title, l.description, !!l.sport || isSportEmployerName(l.employer)))) listings.push(l);
      else run.ruledOut.set(l.sourceId, "not early-career");
    }
  }
  // Sitemap feeds only return pages not stored yet; stored ones stay open while still listed.
  await markSeen("employer", [...run.stillListed]);
  const closedGone = await closeGonePages(db, [...run.gone]);
  if (run.gone.size) console.log(`Employer pages gone (404): ${run.gone.size}; roles closed: ${closedGone}`);
  const now = new Date().toISOString();
  const ruledOut = [...run.ruledOut].map(([source_id, reason]) => ({ source: "employer", source_id, reason, last_seen: now }));
  for (const batch of chunks(ruledOut, 200)) await must(() => db.from("excluded_listings").upsert(batch, { onConflict: "source,source_id" }));
  const saved = await saveCrossCheck("employer", listings, match, byKey);
  console.log(`Employer feeds: ${ok} read, ${failed} unreachable, ${notReached} not reached in time, ${listings.length} early-career UK listings`);
  return { feeds: feeds.length, ok, failed, notReached, ...saved };
}

// Daily coverage score: of open main-list roles at employers we watch, the share that the
// employer feeds also found; plus the share found only by Google Jobs.
async function recordCoverage() {
  const feeds = await selectAll<{ company_key: string; ats: string }>((from, to) => db.from("employer_feeds").select("company_key,ats").order("id").range(from, to));
  const watched = new Set(feeds.filter((f) => f.ats !== "none").map((f) => f.company_key));
  const roles = await selectAll<{ company_key: string | null; sources: string[] }>((from, to) =>
    db.from("roles").select("company_key,sources").eq("is_open", true).eq("kind", "job").eq("part_time", false).in("start_status", ["confirmed", "likely"]).order("id").range(from, to),
  );
  const atWatched = roles.filter((r) => r.company_key && watched.has(r.company_key));
  const viaFeed = atWatched.filter((r) => r.sources.includes("employer")).length;
  const googleOnly = roles.filter((r) => r.sources.length === 1 && r.sources[0] === "google_jobs").length;
  const stats = {
    mainList: roles.length,
    employersWatched: watched.size,
    rolesAtWatchedEmployers: atWatched.length,
    foundByEmployerFeeds: viaFeed,
    coveragePct: atWatched.length ? Math.round((viaFeed / atWatched.length) * 1000) / 10 : null,
    googleOnlyPct: roles.length ? Math.round((googleOnly / roles.length) * 1000) / 10 : null,
    bySource: Object.fromEntries(["reed", "google_jobs", "employer"].map((s) => [s, roles.filter((r) => r.sources.includes(s)).length])),
    health: await healthCheck(db),
    ...(safetyStop ? { safetyStop } : {}),
    ...(linkedIn ? { linkedIn: { ...linkedIn, pct: linkedIn.seen ? Math.round((linkedIn.alreadyHad / linkedIn.seen) * 1000) / 10 : null } } : {}),
  };
  const h = stats.health;
  console.log(`Health check: ${h.passed}/${h.total} passed`);
  for (const c of h.checks.filter((x) => !x.ok)) console.log(`  FAILED ${c.name}: ${c.detail}`);
  await must(() => db.from("coverage_daily").upsert({ day: new Date().toISOString().slice(0, 10), stats }, { onConflict: "day" }));
  return stats;
}

// Google Jobs cross-check. Also measures LinkedIn coverage: of the roles Google shows "via
// LinkedIn", how many the app already had from other sources. A failure (e.g. no credit left)
// is logged and the run carries on.
let linkedIn: { seen: number; alreadyHad: number; added: number } | null = null;
async function googleJobs(stats: Record<string, unknown>, match: Matcher, byKey: Map<string, ExistingRole>, queries: string[], opts?: { depth: number; maxCost: number }) {
  if (!process.env.DATAFORSEO_LOGIN) return;
  try {
    const depth = opts?.depth ?? (await setting("google_jobs.depth", 50));
    const maxCost = opts?.maxCost ?? (await setting("google_jobs.max_cost_usd_per_run", 0.1));
    if (maxCost <= 0) {
      console.log("Google Jobs: paused (spend cap is 0)");
      return;
    }
    const google = await searchGoogleJobs(queries, depth, maxCost);
    console.log(`Google Jobs: ${google.listings.length} listings from ${google.tasks} searches ($${google.costUsd.toFixed(4)})`);
    const known = await selectAll<{ id: number; employer: string; title: string }>((from, to) =>
      db.from("roles").select("id,employer,title").eq("is_open", true).order("id").range(from, to),
    );
    const findRole = knownRoleIndex(known);
    const viaLinkedIn = google.listings.filter((l) => /linkedin/i.test(l.via ?? ""));
    const had = viaLinkedIn.filter((l) => findRole(l.employer, l.title)).length;
    stats.googleJobs = { ...(await saveCrossCheck("google_jobs", google.listings, match, byKey)), costUsd: google.costUsd };
    ranSources.add("google_jobs");
    linkedIn = { seen: viaLinkedIn.length, alreadyHad: had, added: viaLinkedIn.length - had };
    console.log(`LinkedIn (via Google Jobs): ${linkedIn.seen} seen, ${linkedIn.alreadyHad} already in the app, ${linkedIn.added} added`);
  } catch (err) {
    console.error("Google Jobs failed (run continues):", err);
    stats.googleJobsError = String(err);
  }
}

// The watch list is newer than the rest of the run: a failure here is logged and the morning
// run carries on (closing stale roles, tagging, company facts, embeddings).
async function watchList(stats: Record<string, unknown>, match: Matcher, byKey: Map<string, ExistingRole>) {
  try {
    stats.discovered = FEEDS_MATCH || FEEDS_ADDED_BY ? await discoverFeeds(0, 0) : await discoverFeeds();
    console.log("Watch list:", JSON.stringify(stats.discovered));
    stats.employerFeeds = await pullEmployerFeeds(match, byKey);
    ranSources.add("employer");
  } catch (err) {
    console.error("Employer watch list failed (run continues):", err);
    stats.watchListError = String(err);
  }
}

async function enrich(stats: Record<string, unknown>) {
  stats.details = await fillMissingDetails();
  console.log("Employer pages:", JSON.stringify(stats.details));
  stats.inferredStarts = await inferSiblingStarts();
  stats.companies = await refreshCompanies();
  console.log("Companies:", JSON.stringify(stats.companies));
}

async function main() {
  // The schedule fires twice a morning in case GitHub drops or delays one: the second does
  // nothing if a run already started today. A run that failed doesn't count, so the next one retries.
  if (process.argv.includes("--skip-if-ran-today")) {
    const midnight = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
    const { data: earlier } = await db.from("ingest_runs").select("id").eq("job", "daily").gte("started_at", midnight).is("error", null).limit(1);
    if (earlier?.length) {
      console.log("A daily run already started today: nothing to do.");
      return;
    }
  }
  const run = await must<{ id: number }>(() => db.from("ingest_runs").insert({ job: "daily" }).select("id").single());
  const stats: Record<string, unknown> = {};

  try {
    earliestStart = await setting("feed.earliest_start", earliestStart);
    defaultStartYear = Number(String(await setting("visa.assumed_approval_date", "2027-10-31")).slice(0, 4)) || 2027;
    prominenceOf = prominenceIndex(await selectAll<CompanyFacts>((from, to) => db.from("companies").select("key,wikidata_id,employees").order("key").range(from, to)));
    const { sponsors, refreshed } = await refreshSponsors(db);
    stats.sponsors = sponsors.length;
    stats.sponsorRegisterRefreshed = refreshed;
    const match = sponsorMatcher(sponsors);
    console.log(`Sponsor register: ${sponsors.length} entries${refreshed ? " (new file loaded)" : ""}`);

    const existing = await selectAll<ExistingRole>((from, to) =>
      db.from("roles").select("id,dedupe_key,sources,locations,first_seen").order("id").range(from, to),
    );
    const byKey = new Map(existing.map((r) => [r.dedupe_key, r]));

    // Re-save a sweep whose connection dropped: --google-recover <from ISO> <to ISO>
    const recoverAt = process.argv.indexOf("--google-recover");
    if (recoverAt >= 0) {
      const listings = await recoverGoogleJobs(process.argv[recoverAt + 1], process.argv[recoverAt + 2]);
      stats.googleJobs = await saveCrossCheck("google_jobs", listings, match, byKey);
      console.log("Recovered:", JSON.stringify(stats.googleJobs));
      await must(() => db.from("settings").update({ value: 0 }).eq("key", "google_jobs.max_cost_usd_per_run"));
      stats.retagged = await retag(match);
      stats.coverage = await recordCoverage();
      stats.embedded = await embedNewRoles();
      await db.from("ingest_runs").update({ finished_at: new Date().toISOString(), stats }).eq("id", run.id);
      return;
    }

    if (googleSweep) {
      await googleJobs(stats, match, byKey, (process.env.SWEEP_SET === "4" ? SWEEP_QUERIES_4 : process.env.SWEEP_SET === "3" ? SWEEP_QUERIES_3 : process.env.SWEEP_SET === "2" ? SWEEP_QUERIES_2 : SWEEP_QUERIES).slice(Number(process.env.SWEEP_SKIP ?? 0)), { depth: 100, maxCost: Number(process.env.SWEEP_MAX_USD ?? 0.78) });
      // Paused until the top-up is approved: the morning run skips Google Jobs at a zero cap.
      await must(() => db.from("settings").update({ value: 0 }).eq("key", "google_jobs.max_cost_usd_per_run"));
      stats.retagged = await retag(match);
      await enrich(stats);
      stats.coverage = await recordCoverage();
      stats.embedded = await embedNewRoles();
      console.log("Done:", JSON.stringify(stats));
      await db.from("ingest_runs").update({ finished_at: new Date().toISOString(), stats }).eq("id", run.id);
      return;
    }

    if (retagOnly || feedsOnly) {
      if (feedsOnly) {
        await watchList(stats, match, byKey);
      } else stats.retagged = await retag(match);
      await enrich(stats);
      stats.coverage = await recordCoverage();
      stats.embedded = await embedNewRoles();
      console.log("Done:", JSON.stringify(stats));
      await db.from("ingest_runs").update({ finished_at: new Date().toISOString(), stats }).eq("id", run.id);
      return;
    }

    stats.reed = await pullReed(match, byKey);

    await googleJobs(stats, match, byKey, GOOGLE_JOBS_QUERIES);

    await watchList(stats, match, byKey);

    stats.closed = await closeStaleRoles();
    stats.closedReposts = await closeReposts(db);
    // Re-applied every morning so rule fixes reach every stored role (only changed rows are written).
    stats.retagged = await retag(match);
    await enrich(stats);
    stats.coverage = await recordCoverage();
    stats.embedded = await embedNewRoles();

    const { count } = await db.from("roles").select("id", { count: "exact", head: true }).eq("is_open", true);
    stats.openRoles = count;
    console.log("Done:", JSON.stringify(stats));
    await db.from("ingest_runs").update({ finished_at: new Date().toISOString(), stats }).eq("id", run.id);
  } catch (err) {
    // Database and network errors can be plain objects: String() would save "[object Object]".
    const cause = err instanceof Error && err.cause ? ` (${String((err.cause as { message?: string }).message ?? err.cause)})` : "";
    const message = err instanceof Error ? `${err.message}${cause}` : typeof err === "object" ? JSON.stringify(err) : String(err);
    await db.from("ingest_runs").update({ finished_at: new Date().toISOString(), stats, error: message.slice(0, 500) }).eq("id", run.id);
    throw err;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
