// Free text rules (no AI) that read a listing and pull out the facts users filter on.
// Anything a listing doesn't mention stays null, so the UI can show "not stated".

import { isBoardName } from "../../src/lib/format.ts";

export { isBoardName };

export type RoleTags = {
  degree: "First" | "2:1" | "2:2" | null;
  sponsorship: "not_offered" | "offered" | null;
  stages: string[];
  drivingLicence: boolean;
  startText: string | null;
  startDate: string | null;
  deadline: string | null;
  lengthMonths: number | null;
  graduateScheme: boolean;
  programmeTitle: boolean;
  // A graduate job title ("Graduate Accountant", "Finance Graduate"), not "...ideal for graduates".
  graduateTitle: boolean;
  // Temp / immediate jobs ("temporary", "interviewing now"): they start now, not in 2027.
  tempTitle: boolean;
  salaryCompetitive: boolean;
  // Country for roles outside the UK (null = UK). Every user needs sponsorship abroad.
  abroad: string | null;
  immediateStart: boolean;
  aimedAt2027: boolean;
  // How well known the employer is: 2 major, 1 established, 0 other (set in the daily job).
  prominence?: number;
  // The latest year the title names ("Graduate Scheme 2026" -> 2026, "2026/27" -> 2027), if any.
  titleYear?: number | null;
  // When the scheme ends (start + stated length), for the "within my visa" filter. Only set
  // when the listing states a length.
  endDate?: string;
  // The listing is only open to UK/British nationals, or needs security clearance that takes
  // years of UK residence. Only present when true.
  citizensOnly?: boolean;
  // An entry-level job that isn't a graduate scheme ("Partnerships Sales Executive"): shown in
  // the Entry level list, since most start within weeks, not in summer 2027. Only present when true.
  entryLevel?: boolean;
  // The employer is a sport organisation (set in the daily job). Only present when true.
  sport?: boolean;
};

// The date a scheme ends: its start plus its stated length. Mirrors src/lib/visa.ts (schemeStart
// and addMonths): a start given only as a year, or not at all, is taken as September, and month
// arithmetic stays inside the month.
export function schemeEnd(tags: { startDate?: string | null; startText?: string | null; lengthMonths?: number | null }, defaultYear: number): string | null {
  if (!tags.lengthMonths) return null;
  const yearOnly = /^\d{4}$/.test(tags.startText ?? "") || (!!tags.startDate && !tags.startText);
  const start = tags.startDate && !yearOnly ? tags.startDate : `${tags.startDate ? tags.startDate.slice(0, 4) : defaultYear}-09-01`;
  const d = new Date(start);
  if (Number.isNaN(d.getTime())) return null;
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + tags.lengthMonths);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.toISOString().slice(0, 10);
}

// The latest year a title names. "2026/27" and "2026-27" count as 2027.
export function titleYear(title: string): number | null {
  const years = (title.match(/\b20[2-3]\d\b/g) ?? []).map(Number);
  for (const m of title.matchAll(/\b20(\d\d)\s*[/-]\s*(\d\d)\b/g)) years.push(2000 + Number(m[2]));
  return years.length ? Math.max(...years) : null;
}

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
// Full names first so "september" wins over "sep"; abbreviations catch titles like "(Sept 2027)".
const MONTH_RE = [...MONTHS, "sept", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].join("|");
const SEASON_MONTH: Record<string, number> = { spring: 3, summer: 6, autumn: 9, winter: 12 };
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eighteen: 18, twelve: 12, "twenty-four": 24,
};

const NO_SPONSORSHIP = [
  /\bmust (already )?(have|hold) (the )?(legal )?(right|authori[sz]ation|eligibility) to work in (the )?(us|usa|united states|eu|germany|france|netherlands|ireland|canada|australia|singapore|uae|india|switzerland)\b/i,
  /\b(authori[sz]ed|eligible) to work in the (us|united states)\b[^.]{0,40}\bwithout\b/i,
  /\b(unable|not able|cannot|can ?not|can't|do not|don't|will not|won't|not in a position)\s+(to\s+)?(offer|provide|support|consider)?\s*(any\s+)?(visa\s+)?sponsor/i,
  /\bno\s+(visa\s+)?sponsorship\b/i,
  /\bsponsorship\s+(is\s+)?(not|unavailable)\b/i,
  /\bwithout\s+(the\s+need\s+for\s+)?(visa\s+)?sponsorship\b/i,
  /\bdoes\s+not\s+offer\s+(visa\s+)?sponsorship\b/i,
  /\b(do|does|will)\s+not\s+qualify\s+for\s+(visa\s+)?sponsorship\b/i,
  /\bwithout\s+(requiring|needing)\s+(any\s+|current or future\s+)?(visa\s+)?sponsorship\b/i,
  // Wording that rules out a time-limited visa without using the word "no": Nestlé's "right to
  // work in the UK that is not time limited and does not require sponsorship", "permanent right
  // to work", "Graduate Route visa holders are not eligible".
  /\bright to work\b[^.]{0,80}\b(not|isn['’]?t|without( being)?)\s+time[- ]limited\b/i,
  /\b(permanent|indefinite|unrestricted|unlimited)\s+right to work\b/i,
  /\bright to work\b[^.]{0,60}\b(permanently|indefinitely|on a permanent basis|without (any )?(time )?(limit|restriction)s?)\b/i,
  /\b(does|do|that does|which does)\s+not\s+require\s+(visa\s+|skilled worker\s+)?sponsorship\b/i,
  // (no brackets or colons in between: "Graduate visa (X) NOT eligible: Student visa" is a list where the Graduate visa is fine)
  /\b(graduate (route|visa)|post[- ]study work|psw)( visa)?( holders?)?\b[^.:;()]{0,60}\b(not (be )?(eligible|accepted|considered)|cannot be (accepted|considered)|ineligible)\b/i,
  /\b(do not|don['’]t|cannot|can['’]t|unable to)\s+(accept|consider)\b[^.]{0,60}\b(graduate (route|visa)|post[- ]study work|psw|student visa)/i,
];
// Open only to UK nationals, or needing government security clearance (SC/DV), which takes
// years of UK residence. The basic pre-employment check (BPSS) is open to anyone, so it isn't here.
const CITIZENS_ONLY = [
  /\b(must|need to|have to|required to|should)\s+(be|hold)\s+(a\s+|an\s+)?(sole\s+)?(british|uk|united kingdom)\s+(sole\s+)?(national|citizen|nationality|citizenship|passport)/i,
  /\b(sole\s+)?(british|uk)\s+(nationals?|citizens?|nationality|citizenship|passport holders?)\s+(only|is required|are required|required|is essential|is a requirement)\b/i,
  /\b(only|exclusively)\s+(open|available)\s+to\s+(sole\s+)?(british|uk)\s+(nationals?|citizens?|passport holders?)\b/i,
  /\b(sole\s+)?(british|uk)\s+national(s|ity)?\b[^.\n]{0,50}\b(required|essential|only|mandatory)\b/i,
  /\b(hold|holding|obtain|obtaining|achieve|achieving|gain|gaining|undergo|pass|subject to|eligible for|eligibility for|require[sd]?)\b[^.\n]{0,60}\b(sc|dv)\b[\s)-]*(level\s+)?(security\s+)?(clearance|cleared|vetting)\b/i,
  /\b(security check\s*\(sc\)|developed vetting|sc[- ]cleared|dv[- ]cleared|sc clearance|dv clearance)\b/i,
  /\b(resid(ed|ent|ing)|lived|living)\s+in\s+the\s+(uk|united kingdom)\s+for\s+(at least\s+|a minimum of\s+)?(the\s+)?(last\s+|past\s+|previous\s+)?(3|three|5|five|10|ten)\s+years\b/i,
  /\b(3|three|5|five|10|ten)\s+years['’]?\s+(of\s+)?(continuous\s+)?(uk\s+)?residen(cy|ce)\b/i,
];
// "No security clearance is needed", "SC clearance is not required".
const NO_CLEARANCE = /\b(no|not require|doesn['’]t require|does not require|without)\b[^.\n]{0,30}\b(security clearance|sc clearance|dv clearance)\b|\b(clearance)\b[^.\n]{0,20}\b(is|are)\s+not\s+(required|needed)\b/i;

const OFFERS_SPONSORSHIP = [
  /\b(visa|work permit|relocation)\s+(support|assistance|package|sponsorship)\s+(is\s+)?(available|provided|offered|included)\b/i,
  /\b(we|will)\s+(provide|offer|support)\s+(visa|work permit|relocation)\b/i,
  /\b(visa\s+)?sponsorship\s+(is\s+)?(available|offered|provided|possible)\b/i,
  /\bwe\s+(can|will|are able to)\s+(offer\s+|provide\s+)?(visa\s+)?sponsor/i,
  /\bopen to (candidates|applicants) (requiring|who require|needing) (visa )?sponsorship\b/i,
];

const STAGES: [string, RegExp][] = [
  ["Online tests", /\b(online|psychometric|numerical|verbal|logical|situational judge?ment|aptitude)\s+(test|assessment|reasoning)s?\b/i],
  ["Video interview", /\b(video|recorded|digital|hirevue|on-?demand)\s+interview/i],
  ["Assessment centre", /\bassessment\s+(centre|center|day)s?\b/i],
  ["Case study", /\bcase\s+stud(y|ies)\b/i],
  ["Interview", /\b(final|face[- ]to[- ]face|in[- ]person|panel|telephone|phone)\s+interview/i],
];

// Some employers name the place only in the title ("Sales Graduates 2027 | Manchester"). Used when a
// listing has no location of its own. Only city names that can't be read as ordinary words or
// surnames are here (so not Reading, Bath, York, Hull, Lincoln, Chester, Derby...).
const TITLE_CITIES = [
  "London", "Manchester", "Birmingham", "Leeds", "Glasgow", "Edinburgh", "Bristol", "Cardiff", "Belfast", "Liverpool", "Newcastle", "Sheffield", "Nottingham",
  "Leicester", "Coventry", "Cambridge", "Oxford", "Southampton", "Portsmouth", "Brighton", "Milton Keynes", "Aberdeen", "Dundee", "Swansea", "Exeter", "Plymouth",
  "Norwich", "Stoke-on-Trent", "Wolverhampton", "Sunderland", "Middlesbrough", "Swindon", "Warrington", "Stockport", "Slough", "Guildford", "Crawley", "Ipswich",
  "Peterborough", "Northampton", "Cheltenham", "Gloucester", "Basingstoke", "Watford", "Croydon", "Maidenhead", "Solihull", "Doncaster", "Huddersfield", "Bournemouth",
  "Chelmsford", "Inverness",
];
const TITLE_CITY_RE = new RegExp(`(?<![\\w-])(${TITLE_CITIES.join("|")})(?![\\w-])`, "gi");
export function placesInTitle(title: string): string[] {
  const found = [...title.matchAll(TITLE_CITY_RE)].map((m) => TITLE_CITIES.find((c) => c.toLowerCase() === m[1].toLowerCase())!);
  return [...new Set(found)];
}

function parseMonthYear(month: string, year: string): string {
  const key = month.toLowerCase();
  const m = MONTHS.findIndex((full) => full.startsWith(key.slice(0, 3))) + 1 || SEASON_MONTH[key] || 1;
  return `${year}-${String(m).padStart(2, "0")}-01`;
}

// "The program will officially start on 01.03.2027" (day first, as UK and European adverts write it).
function numericStart(text: string): { startText: string; startDate: string } | null {
  const m = text.match(/\b(?:start(?:ing|s)?|commenc\w*)\b(?:\s+dates?)?[^.\n\d]{0,30}?\b(\d{1,2})[./](\d{1,2})[./](202[6-9])\b/i);
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12 || Number(m[1]) < 1 || Number(m[1]) > 31) return null;
  const name = MONTHS[month - 1];
  return { startText: `${name[0].toUpperCase()}${name.slice(1)} ${m[3]}`, startDate: `${m[3]}-${String(month).padStart(2, "0")}-01` };
}

function findStart(text: string): { startText: string | null; startDate: string | null } {
  const patterns = [
    // (whole words only: "January 2028 Starting salary: £36,500" is not a January 2028 start)
    new RegExp(`\\b(${MONTH_RE}|spring|summer|autumn|winter)\\s+(202[6-9])\\s+(starts?|intakes?|cohorts?|entry)\\b`, "i"),
    new RegExp(`\\((${MONTH_RE})\\s+(202[6-9])(?:\\s+(?:start|intake))?\\)`, "i"),
    new RegExp(`\\b(?:start(?:ing|s)?|commenc\\w*|join(?:ing)?|intake)\\b[^.\\n]{0,40}?\\b(${MONTH_RE}|spring|summer|autumn|winter)\\s+(202[6-9])`, "i"),
    // "Start date: September 2027", "Start date: Monday, 28 June 2027", label and value on separate lines
    new RegExp(`\\bstart(?:ing)? dates?\\b\\s*[:\\-–]?\\s*(?:[a-z]+day,?\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?(${MONTH_RE})\\s+(202[6-9])`, "i"),
    // "available to work full-time from September 2027 to September 2028" (adidas)
    new RegExp(`\\bfrom\\s+(${MONTH_RE})\\s+(202[6-9])\\s+(?:to|until|till|through|[-–—])\\s+(?:${MONTH_RE})\\s+202[6-9]`, "i"),
    // the applicant's availability ("be available to work from...", "availability to join in..."), not
    // something else being available ("teacher training routes available from September 2027")
    new RegExp(`\\bavailab(?:le|ility)\\s+to\\s+(?:work|start|join|commence)\\b[^.\\n]{0,50}?\\b(?:from|in)\\s+(${MONTH_RE})\\s+(202[6-9])`, "i"),
    /\b(202[6-9])\s+(?:graduate\s+)?(?:intake|start|cohort|programme|scheme)\b/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    if (m.length === 2 || /^\d{4}$/.test(m[1])) {
      // A full date elsewhere in the advert says more than the year alone.
      return numericStart(text) ?? { startText: m[1], startDate: `${m[1]}-01-01` };
    }
    const label = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
    return { startText: `${label} ${m[2]}`, startDate: parseMonthYear(m[1], m[2]) };
  }
  return numericStart(text) ?? { startText: null, startDate: null };
}

// "Salary: £34,000 per annum + £2,000 welcome bonus" -> 34,000. Yearly amounts only, from a
// line that talks about salary or pay (bonuses, allowances and hourly rates are ignored).
export function findSalary(text: string): { min: number; max: number } | null {
  const toNumber = (amount: string, k: string | undefined) => {
    const n = Number(amount.replace(/,/g, ""));
    return k ? n * 1000 : n;
  };
  for (const raw of text.split(/\n|(?<=\.)\s+/)) {
    const line = raw.replace(/\s+/g, " ");
    if (!/£/.test(line) || /\b(per hour|an hour|p\/h|hourly|per day|a day|daily rate)\b/i.test(line)) continue;
    // A line about pay: a pay word, or simply a range of two yearly amounts ("£28,000 - £35,000").
    const aboutPay = /\b(salary|salaries|pay|per annum|p\.?a\.?|a year|per year|annual|starting|package|base|basic|doe|up to|circa|negotiable|£\d{2}k)\b/i.test(line);
    const bareRange = /£\s?\d{2,3}(?:,\d{3}|k)\s*(?:-|–|—|to)\s*£\s?\d{2,3}(?:,\d{3}|k)/i.test(line);
    // (a bare range about earnings in later years or commission isn't the starting salary)
    // A scheme page that shows the figure on a line of its own ("£32,000", then "plus a £2,000 welcome bonus").
    const alone = /^\s*£\s?\d{2,3},\d{3}\s*$/.test(line);
    if (!aboutPay && !alone && !(bareRange && !/\b(earn|earning|earnings|potential|ote|commission|year (one|two|three|\d)|revenue|turnover|funding|budget)\b/i.test(line))) continue;
    const amounts: number[] = [];
    for (const m of line.matchAll(/£\s?(\d{1,3}(?:,\d{3})+|\d{2,3}(?:\.\d)?)\s?(k|K)?\b(?!\s*(?:[\w-]+\s+){0,2}(bonus|allowance|relocation|sign[- ]?on|golden hello|signing|ote)\b)/g)) {
      // (an amount is left out only when it is itself the bonus or the on-target figure: "£33,000 and
      // a joining bonus of £2,000" keeps the £33,000)
      if (/\b(bonus|allowance|relocation|sign[- ]?on|golden hello|signing|ote)\b[^£]{0,8}$/i.test(line.slice(0, m.index))) continue;
      const n = toNumber(m[1], m[2]);
      if (n >= 16000 && n <= 120000) amounts.push(n);
    }
    if (amounts.length) return { min: Math.min(...amounts.slice(0, 2)), max: Math.max(...amounts.slice(0, 2)) };
  }
  return null;
}

function findDeadline(text: string): string | null {
  const re = new RegExp(
    `\\b(?:closing date|deadline|applications? close|close[sd]? on|closes|apply by|applications? (?:must be|should be) (?:received|submitted) by|(?:apply|submit)\\b[^.\\n]{0,60}?\\bno later than)\\b[^.]{0,30}?\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_RE})\\s*,?\\s*(202[6-9])?`,
    "i",
  );
  const m = text.match(re);
  if (!m) return null;
  // Short names count too ("10 Jan"): matched on the first three letters.
  const month = MONTHS.findIndex((full) => full.startsWith(m[2].toLowerCase().slice(0, 3))) + 1;
  const year = m[3] ?? String(new Date().getFullYear() + (month < new Date().getMonth() + 1 ? 1 : 0));
  const iso = `${year}-${String(month).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  // A date that doesn't exist ("31 February") isn't a deadline, and the database would reject it.
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

// The length of the whole scheme or contract: "two-year Engineering Graduate Development Programme",
// "18-month rotational programme", "Graduate Program - 24 Month Rotation". Up to three describing
// words may sit between the length and the noun, but not joining words, so "a 6-month review of
// the programme" doesn't count. Placements inside a scheme never count.
const LENGTH_FILLER = "(?:(?!(?:of|the|in|to|for|and|with|on|a|an|at|after|before|into|from|per|or)\\b)[\\w&-]+\\s+){0,3}";
const LENGTH_RE = new RegExp(
  `\\b(\\d{1,2}|one|two|three|four|five|six|twelve|eighteen|twenty-four)[- ](year|month)s?(?:[- ]long)?\\s+${LENGTH_FILLER}(programmes?|programs?|schemes?|contracts?|fixed[- ]term|apprenticeships?|rotations?|rotational)\\b`,
  "gi",
);
const NOT_THE_JOB = /\b(degree|undergraduate|postgraduate|masters?|msc|phd|doctoral|course|university|capital|delivery|investment|framework|infrastructure|construction|research|study|studies|experience|probation|probationary)\b/i;
// "four hands-on, six-month rotations", "two 18-month rotations": the length of one part, not of the scheme.
const COUNTED_PARTS = /\b(two|three|four|five|six|\d)\s+(?:[\w-]+,?\s+){0,2}$/i;

function findLengthMonths(text: string): number | null {
  const months = (amount: string, unit: string) => {
    const n = Number(amount) || NUMBER_WORDS[amount.toLowerCase()];
    return n ? (unit.toLowerCase() === "year" ? n * 12 : n) : null;
  };
  for (const m of text.matchAll(LENGTH_RE)) {
    if (/^rotation/i.test(m[3]) && COUNTED_PARTS.test(text.slice(Math.max(0, m.index - 30), m.index))) continue;
    // Not the job's length: a degree ("3-year undergraduate degree program") or a client's
    // project ("a major 5-year capital delivery programme").
    if (NOT_THE_JOB.test(m[0])) continue;
    const n = months(m[1], m[2]);
    if (n && n <= 48) return n;
  }
  // "taking you on a 23 month learning journey"
  const journey = text.match(/\b(\d{1,2})[- ](year|month)s?\s+(?:[\w-]+\s+){0,2}journey\b/i);
  if (journey) return months(journey[1], journey[2]);
  // "Over two years, you will develop..." on a scheme's own page
  const over = text.match(/\bover\s+(?:the\s+(?:next|course of)\s+)?(\d|one|two|three|four)\s+(year)s?,?\s+(?:you|our graduates|graduates)\b/i);
  if (over) return months(over[1], over[2]);
  // "three 12-month placements": the parts add up to the whole
  const parts = text.match(/\b(two|three|four|five|six|[2-6])\s+(?:(?!(?:or|to|and)\b)[\w-]+,?\s+){0,2}(\d{1,2}|six|twelve|eighteen)[- ](month)s?\s+(?:[\w-]+\s+){0,1}(placements|rotations)\b/i);
  if (parts && !/\bup to\s*$/i.test(text.slice(Math.max(0, parts.index! - 8), parts.index))) {
    const count = Number(parts[1]) || NUMBER_WORDS[parts[1].toLowerCase()];
    const each = months(parts[2], parts[3]);
    if (count && each && count * each <= 48) return count * each;
  }
  // "Duration: 6 months"
  const stated = text.match(/\bduration\s*(?:is|of|:|-|–)?\s*(\d{1,2})\s*(year|month)s?\b/i);
  if (stated) return months(stated[1], stated[2]);
  // Stated as dates: "from September 2027 to September 2028" is 12 months. Not when it is a
  // window of possible start dates ("flexible start date from January 2027 to September 2027").
  const range = text.match(new RegExp(`\\bfrom\\s+(${MONTH_RE})\\s+(202[6-9])\\s+(?:to|until|till|through|[-–—])\\s+(${MONTH_RE})\\s+(202[6-9])`, "i"));
  if (!range || /\bstart(ing)? dates?\b[^.\n]{0,40}$/i.test(text.slice(Math.max(0, range.index! - 60), range.index))) return null;
  const [from, to] = [new Date(parseMonthYear(range[1], range[2])), new Date(parseMonthYear(range[3], range[4]))];
  const span = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
  return span >= 3 && span <= 48 ? span : null;
}

// Scope rule: does this listing read as a graduate / early-career role at all? Reed's own
// graduate flag also returns senior roles, so every listing passes through this first.
const SENIOR_TITLE = /\b(senior|snr|sr|principal|head of|director|vp|avp|svp|evp|vice[- ]president|president|chief|partner)\b|\b(team|tech|technical|project|engineering|design|mechanical|electrical|site|shift)\s+lead\b/i;
const EARLY_TITLE = /\b(graduate|grad|trainee|junior|entry[- ]level|early careers?|intern|internship|assistant|associate|analyst|coordinator|executive|administrator|advisor|adviser)\b/i;
const EARLY_TEXT = /\b(graduates?|grad (scheme|programme)|entry[- ]level|trainee|recent(ly)? graduated?|final[- ]year (students?|undergraduates?)|no (prior |previous )?experience (is )?(required|needed|necessary)|full training (is )?(given|provided)|early careers?|first (step|role) in your career|class of 2027|2027 (start|intake|cohort|graduates?))\b/i;
const GRAD_IN_TITLE = /\b(graduate|grad|trainee|junior|entry[- ]level|early careers?|intern|internship|work experience)\b/i;

// Titles that are early-career by definition even if the wording never says "graduate".
const EARLY_ONLY_TITLE = /\b(summer analysts?|summer associates?|off[- ]cycle|spring week|spring insight|insight (day|week|programme|program)|vacation scheme|training contract|early talent|early professionals?|emerging talent|(analyst|associate|leadership|rotational) program(me)?|20(27|28)\s+(analyst|associate)|(analyst|associate)\D{0,20}20(27|28))\b/i;

// Our users' rule: no placements or apprenticeships anywhere on the platform, whatever the start
// date (they've already done their placement). A job about them ("Placement Officer") is different.
const PLACEMENT_TITLE = /\b(apprentices?|apprenticeships?|placements?|year in industry|industrial year|sandwich year)\b/i;
const ABOUT_PLACEMENTS = /\b(apprenticeships?|placements?)\s+(coordinator|co-ordinator|officer|consultant|recruiter|advisor|adviser|tutor|assessor|trainer|coach|lecturer|manager|administrator|lead|support)\b/i;
export function isPlacementOrApprenticeship(title: string): boolean {
  return PLACEMENT_TITLE.test(title) && !ABOUT_PLACEMENTS.test(title);
}

export function isSeniorTitle(title: string): boolean {
  // "Manager" / "Lead" on their own are experienced roles ("Marketing Lead", "Sales Manager");
  // with a graduate word they aren't ("Graduate Trainee Manager").
  return (SENIOR_TITLE.test(title) || /\b(manager|lead)\b/i.test(title)) && !GRAD_IN_TITLE.test(title);
}

// Roles outside the UK that slip in through broad searches (e.g. "On site, Berlin").
const ABROAD = /\b(malaysia|kuala lumpur|cyberjaya|taiwan|taipei|germany|berlin|munich|frankfurt|hamburg|france|paris|lyon|spain|madrid|barcelona|netherlands|amsterdam|rotterdam|republic of ireland|dublin|cork|galway|limerick|waterford|kilkenny|sligo|athlone|dundalk|drogheda|letterkenny|maynooth|usa|u\.s\.|united states|new york|california|texas|chicago|boston|pennsylvania|villanova|canada|toronto|india|bangalore|bengaluru|mumbai|singapore|australia|sydney|melbourne|dubai|uae|hong kong|switzerland|zurich|geneva|sweden|stockholm|denmark|copenhagen|norway|oslo|poland|warsaw|krakow|italy|milan|rome|belgium|brussels|portugal|lisbon|austria|vienna|czech|prague|luxembourg|south africa|philippines|china|shanghai|japan|tokyo)\b/i;

const COUNTRY: [RegExp, string][] = [
  [/\b(germany|berlin|munich|frankfurt|hamburg)\b/i, "Germany"], [/\b(france|paris|lyon)\b/i, "France"],
  [/\b(spain|madrid|barcelona)\b/i, "Spain"], [/\b(netherlands|amsterdam|rotterdam)\b/i, "Netherlands"],
  [/\b(republic of ireland|dublin|cork|galway|limerick|waterford|kilkenny|sligo|athlone|dundalk|drogheda|letterkenny|maynooth)\b/i, "Ireland"], [/\b(usa|u\.s\.|united states|new york|california|texas|chicago|boston|pennsylvania|villanova)\b/i, "United States"],
  [/\b(canada|toronto)\b/i, "Canada"], [/\b(india|bangalore|bengaluru|mumbai)\b/i, "India"], [/\b(singapore)\b/i, "Singapore"],
  [/\b(australia|sydney|melbourne)\b/i, "Australia"], [/\b(dubai|uae)\b/i, "UAE"], [/\b(hong kong)\b/i, "Hong Kong"],
  [/\b(switzerland|zurich|geneva)\b/i, "Switzerland"], [/\b(sweden|stockholm)\b/i, "Sweden"], [/\b(denmark|copenhagen)\b/i, "Denmark"],
  [/\b(norway|oslo)\b/i, "Norway"], [/\b(poland|warsaw|krakow)\b/i, "Poland"], [/\b(italy|milan|rome)\b/i, "Italy"],
  [/\b(belgium|brussels)\b/i, "Belgium"], [/\b(portugal|lisbon)\b/i, "Portugal"], [/\b(austria|vienna)\b/i, "Austria"],
  [/\b(czech|prague)\b/i, "Czechia"], [/\b(luxembourg)\b/i, "Luxembourg"], [/\b(south africa)\b/i, "South Africa"],
  [/\b(philippines)\b/i, "Philippines"], [/\b(china|shanghai)\b/i, "China"], [/\b(japan|tokyo)\b/i, "Japan"], [/\b(qatar)\b/i, "Qatar"],
  [/\b(malaysia|kuala lumpur|cyberjaya)\b/i, "Malaysia"], [/\b(taiwan|taipei)\b/i, "Taiwan"],
];

// The country of a role outside the UK, or null for a UK role.
export function countryOf(title: string, location: string | null): string | null {
  if (!isOutsideUk(title, location)) return null;
  const text = `${location ?? ""} ${title}`;
  const code = (location ?? "").match(COUNTRY_CODE_FIRST)?.[1];
  return COUNTRY.find(([re]) => re.test(text))?.[1] ?? (code && CODE_COUNTRY[code]) ?? "Abroad";
}

// Some hiring systems start the place with a country code ("DEU – Amberg Office", Wasserman's).
const COUNTRY_CODE_FIRST = /^\s*([A-Z]{3})\s+[–—-]\s/;
const CODE_COUNTRY: Record<string, string> = { DEU: "Germany", FRA: "France", ESP: "Spain", NLD: "Netherlands", ITA: "Italy", CHE: "Switzerland", IRL: "Ireland", USA: "United States", CAN: "Canada", AUS: "Australia", ARE: "UAE", SGP: "Singapore", IND: "India", BEL: "Belgium", SWE: "Sweden", DNK: "Denmark", PRT: "Portugal", JPN: "Japan", CHN: "China", QAT: "Qatar", SAU: "Saudi Arabia", MEX: "Mexico", BRA: "Brazil" };

export function isOutsideUk(title: string, location: string | null): boolean {
  const place = location ?? "";
  const code = place.match(COUNTRY_CODE_FIRST)?.[1];
  if (code) return code !== "GBR";
  // "Graduate Associate, relocate to Dubai" is a job abroad even when the advert is placed in London.
  const movingTo = title.match(/\brelocat(?:e|es|ing|ion)\s+to\s+([^,|–-]{2,40})/i)?.[1];
  if (movingTo && ABROAD.test(movingTo)) return true;
  if (/\b(uk|united kingdom|england|scotland|wales|northern ireland|london)\b/i.test(place)) return false;
  return ABROAD.test(place) || ABROAD.test(title.replace(/\b(international|global|europe|emea)\b/gi, ""));
}

// Job boards sometimes appear as the "employer" in Google Jobs. The real employer is often at
// the end of the title ("... Programme - Macquarie Group"); otherwise the board name stays.
export function employerFromTitle(title: string): string | null {
  const m = title.match(/\s[-–—|]\s([A-Z][\w&.'’ ]{2,50})$/) ?? title.match(/\sat\s([A-Z][\w&.'’ ]{2,50})$/);
  if (!m) return null;
  const name = m[1].trim();
  // Not a place, programme word or work pattern.
  if (/\b(london|manchester|birmingham|leeds|edinburgh|glasgow|bristol|uk|remote|hybrid|on[- ]?site|graduate|programme|program|scheme|intake|20\d\d|operations|career|leadership|growth|launch)\b/i.test(name)) return null;
  return name;
}

// ---- Entry-level jobs that aren't graduate schemes (Mihir, 22 Dec 2026) ----
// Everton's "Partnerships Sales Executive" was missed because no graduate word is in its title.
// A junior job title in a commercial field counts as entry-level, as does a junior AI role;
// at sport employers the fields are wider (events, ticketing, media). Shop-floor, casual and
// care jobs share the same words ("Sales Assistant") and are left out.
const ENTRY_ROLE = /\b(executive|exec|coordinator|co-ordinator|assistant|associate|administrator|officer|representative|specialist|analyst|sdr|bdr)\b/i;
const ENTRY_FIELD = /\b(sales|business development|commercial|partnerships?|sponsorships?|marketing|brand|accounts?|client (services?|success)|customer success|crm|e-?commerce|trading|merchandis(e|ing|er)|social media|digital|content|communications|pr|campaigns?|growth|insights?|lead generation)\b/i;
const SPORT_FIELD = /\b(events?|ticketing|membership|fan (engagement|experience)|supporter (services|engagement|liaison)|media|licensing|hospitality)\b/i;
const AI_WORD = /\b(AI|A\.I\.|GenAI|LLMs?)\b|\b(artificial intelligence|generative ai|gen ai|machine learning|prompt engineer(ing)?)\b/i;
const NOT_ENTRY = /\b(sales assistants?|sales associates?|sales advisors?|store|shop|retail (assistant|associate|advisor|adviser)|stock|warehouse|casual|match ?day|seasonal|temporary|temp|zero[- ]hours?|bank|part[- ]time|weekend|evenings?|kitchen|chef|bar|waiter|waitress|waiting|housekeep\w*|cleaner|cleaning|steward\w*|security|lifeguard|recreation|leisure assistant|swim\w*|coach\w*|teacher|teaching|nursery|care|healthcare|nurse|dental|pharmacy|medical|clinical|physio\w*|accounts? (payable|receivable|assistant|officer|administrator|clerk)|accounts|finance|financial|payroll|credit control|legal|paralegal|hr|human resources|people|recruit\w*|talent (acquisition|partner|coordinator|co-ordinator|advisor|adviser|team|pool|specialist|sourcer|officer|administrator)|visual merchandis\w*|resourc\w*|technician|mechanic|driver|delivery|executive (assistant|chef|director|producer|officer|pa|housekeeper|head|coach|search|chair)|personal assistant|non[- ]executive|commission[- ]only|door[- ]to[- ]door|field sales|telesales|call centre|contact centre|customer service|estate agen\w*|lettings|negotiator|mortgage|insurance|claims|safety|investigation|volunteers?|grounds?|facilit(y|ies)|therapist|funding|safeguarding|welfare|academy|education|player|development officer|fundrais\w*)\b/i;
const NOT_ENTRY_ROLE = /\b(engineer(ing)?|developer|architect|scientist)\b/i;
// "Partner Brand Marketing Executive" works with partner brands, and an agency's "Assistant
// Account Manager" is its junior rung: neither is the senior "Partner" or "Manager".
const juniorForm = (title: string) =>
  title
    .replace(/\bpartner(?=\s+(brand|marketing|sales|success|programme|program|accounts?|development|operations|enablement|support|relations)\b)/i, "")
    .replace(/\bassistant\s+((?:key\s+)?account|brand|marketing|partnerships?|sponsorships?|commercial|category|digital|pr|social media|content|campaigns?|e-?commerce)\s+manager\b/i, "assistant $1 executive");
export function isEntryTitle(rawTitle: string, sport = false): boolean {
  const title = juniorForm(rawTitle);
  if (isSeniorTitle(title) || isPlacementOrApprenticeship(title) || NOT_ENTRY.test(title)) return false;
  if (AI_WORD.test(title)) return true;
  if (!ENTRY_ROLE.test(title) || NOT_ENTRY_ROLE.test(title)) return false;
  return ENTRY_FIELD.test(title) || (sport && SPORT_FIELD.test(title));
}
// Entry-level by its job title alone, with no graduate or trainee word: the Entry level list.
export function isEntryOnly(title: string, sport = false): boolean {
  return isEntryTitle(title, sport) && !GRAD_IN_TITLE.test(title) && !EARLY_ONLY_TITLE.test(title);
}
// "Minimum 3 years' experience", "5+ years of B2B sales experience": not an entry-level job.
const YEARS_NEEDED = /\b([3-9]|1\d)\s*\+?\s*(?:(?:-|to|–)\s*\d+\s*)?(?:years?|yrs?)[’']?\s+(?:of\s+)?(?:[\w&/-]+\s+){0,4}?experience\b/i;
export const wantsExperience = (description: string) => YEARS_NEEDED.test(description);

// sport: the employer is a sport organisation (wider entry-level fields apply there).
export function isEarlyCareer(title: string, description: string, sport = false): boolean {
  const entry = isEntryTitle(title, sport) && !wantsExperience(description);
  if ((isSeniorTitle(title) && !entry) || isPlacementOrApprenticeship(title)) return false;
  if (GRAD_IN_TITLE.test(title) || EARLY_ONLY_TITLE.test(title)) return true;
  if (entry) return true;
  return EARLY_TEXT.test(`${title}\n${description}`) && (EARLY_TITLE.test(title) || /\bgraduates?\b/i.test(description));
}

// Internships are stored but kept out of the main list (placements and apprenticeships aren't
// stored at all; the matches below are a backstop for older rows).
export function roleKind(title: string): "job" | "internship" | "apprenticeship" {
  if (/\b(intern|interns|internship|internships|placement|work experience|work placement|vacation scheme|insight (day|week|programme)|spring week|summer analyst)\b/i.test(title)) return "internship";
  if (/\bapprentice(ship)?\b/i.test(title)) return "apprenticeship";
  return "job";
}

// When does the role start, relative to the earliest start users can take (June 2027)?
//   confirmed: the listing states a start on or after that date
//   likely:    no exact date, but it's aimed at 2027 starters ("2027 intake", "final-year students")
//   before:    it states an earlier start, or an immediate / ASAP start
//   unknown:   it doesn't say (the daily job then reads the employer's own page, and
//              counts it as likely when the same employer's other graduate roles are for 2027)
export type StartStatus = "confirmed" | "likely" | "before" | "unknown";

// "Graduate Accountant", "Finance Graduate", "Graduate - Marketing" are graduate jobs; titles
// that only say the job suits graduates ("...ideal for graduates", "graduates welcome") aren't.
export function isGraduateTitle(title: string): boolean {
  if (!/\b(graduates?|grads?)\b/i.test(title)) return false;
  if (/\b(for|ideal for|suit(s|able for)?|welcome|recent|attention|calling all|open to|including|and)\s+(recent\s+)?graduates?\b|\bgraduates?\s+(welcome|wanted|considered|encouraged)\b|\bnon[- ]graduate\b|\bgraduate (calibre|level|caliber)\b/i.test(title)) return false;
  return true;
}

// Job boards and Google sometimes label a role part-time wrongly. A graduate job or scheme is
// full-time unless its own title says otherwise (Sky's Finance Graduate Programme was hidden this way).
export function isPartTime(flag: boolean | null | undefined, title: string): boolean {
  if (/\bpart[- ]?time\b/i.test(title)) return true;
  return !!flag && !isGraduateTitle(title);
}

export function startStatus(tags: RoleTags, earliestStart: string): StartStatus {
  if (tags.startDate && tags.startText !== tags.startDate.slice(0, 4)) {
    return tags.startDate >= earliestStart ? "confirmed" : "before";
  }
  if (tags.immediateStart || tags.tempTitle) return "before";
  if (tags.startText && /^\d{4}$/.test(tags.startText)) {
    return Number(tags.startText) >= Number(earliestStart.slice(0, 4)) ? "likely" : "before";
  }
  if (tags.aimedAt2027) return "likely";
  // A title naming only an earlier year ("Graduate Scheme UK 2026", "2025 Graduate Associate") is
  // an old intake, or at best one we can't call a 2027 start: it leaves the main list.
  const firstYear = Number(earliestStart.slice(0, 4));
  if (tags.titleYear && tags.titleYear < firstYear) return tags.titleYear < firstYear - 1 ? "before" : "unknown";
  // A graduate scheme or programme advertised in this recruiting season (autumn 2026 onwards)
  // is for the 2027 intake, even when the listing doesn't repeat the date.
  if (tags.programmeTitle || tags.graduateTitle) return "likely";
  return "unknown";
}

// "You must have a full manual UK or EU driving licence", "Driving licence and access to transport".
// Not when the listing says a licence is only desirable.
const LICENCE_NEEDED = [
  /\b(full|valid|clean|current|manual)\s+(?:[\w/]+\s+){0,4}(driving\s+)?licen[cs]e\b/i,
  /\bdriving\s+licen[cs]e\s+(is\s+)?(required|essential|needed|necessary)\b/i,
  /\b(must|need to|required to|will need to)\s+(hold|have|possess)\s+(a\s+|an\s+)?(?:[\w/]+\s+){0,4}driving\s+licen[cs]e\b/i,
  /\bdriving\s+licen[cs]e\s+(and|&|with|plus)\s+(access to|own|use of|your own)\s+(a\s+)?(car|vehicle|transport)\b/i,
];
const LICENCE_OPTIONAL = /\b(desirable|preferred|preferable|advantage|advantageous|beneficial|ideally|nice to have|not (essential|required|necessary)|or willing(ness)? to|working towards)\b/i;
function needsDrivingLicence(text: string): boolean {
  for (const sentence of text.split(/\n|(?<=[.!?])\s+|•/)) {
    if (!/licen[cs]e/i.test(sentence)) continue;
    if (!/driving|drive|manual|uk licen/i.test(sentence) && !/\bfull\s+(uk\s+)?licen[cs]e\b/i.test(sentence)) continue;
    if (LICENCE_NEEDED.some((re) => re.test(sentence)) && !LICENCE_OPTIONAL.test(sentence)) return true;
  }
  return false;
}

export function tagListing(title: string, description: string): RoleTags {
  const text = `${title}\n${description}`;

  let degree: RoleTags["degree"] = null;
  if (/\b2[:.]2\b|\blower second\b/i.test(text)) degree = "2:2";
  else if (/\b2[:.]1\b|\bupper second\b/i.test(text)) degree = "2:1";
  else if (/\bfirst[- ]class\b/i.test(text)) degree = "First";

  // Application forms list answers for the applicant to pick ("I'm a UK citizen with an indefinite
  // right to work and no sponsorship requirement"). Those are options, not the employer's rule,
  // so first-person lines are left out (L'Oréal's graduate scheme was flagged this way).
  const employerWords = text.replace(/(^|[•\n.?:;])\s*I(['’]m| am| hold| have| will| do| require| need)\b[^•\n.?;]*/gi, "$1 ");
  let sponsorship: RoleTags["sponsorship"] = null;
  if (NO_SPONSORSHIP.some((re) => re.test(employerWords))) sponsorship = "not_offered";
  else if (OFFERS_SPONSORSHIP.some((re) => re.test(employerWords))) sponsorship = "offered";

  const { startText, startDate } = findStart(text);
  const citizensOnly = CITIZENS_ONLY.some((re) => re.test(employerWords)) && !NO_CLEARANCE.test(employerWords);

  return {
    ...(citizensOnly ? { citizensOnly: true } : {}),
    degree,
    sponsorship,
    stages: STAGES.filter(([, re]) => re.test(text)).map(([label]) => label),
    drivingLicence: needsDrivingLicence(text),
    startText,
    startDate,
    deadline: findDeadline(text),
    lengthMonths: findLengthMonths(text),
    graduateTitle: isGraduateTitle(title),
    tempTitle: /\b(temp|temporary|interviewing now|immediate(ly)?|asap|start (this|next) week|christmas|seasonal)\b/i.test(title),
    programmeTitle: /\b(graduate|grad)\b.{0,30}\b(scheme|programme|program|intake|cohort|academy|rotation)\b|\b(scheme|programme|program)\b.{0,30}\bgraduates?\b|\bgraduate development\b/i.test(title),
    abroad: countryOf(title, ""),
    salaryCompetitive: /\b(competitive (salary|pay|package|remuneration|starting salary|base)|salary:?\s*(is\s*)?competitive|salary\s*-\s*competitive)\b/i.test(text),
    graduateScheme: /\bgraduate\s+(scheme|programme|program|trainee|development programme|training scheme)\b/i.test(text),
    immediateStart: /\b(immediate(ly)? start|start(ing)? (asap|immediately|straight away)|asap start|available to start immediately|start date:?\s*(asap|immediate))/i.test(text),
    titleYear: titleYear(title),
    aimedAt2027: /\b(graduate|programme|program|scheme|intake|rotation|cohort)\b[^\n.]{0,40}\b2027\b|\b2027\b[^\n.]{0,25}\b(graduate|programme|program|scheme|intake|cohort)\b|\b(class of 2027|2027 (graduates?|intake|cohort|start|entry)|graduating (in |summer )?2027|final[- ]year (students?|undergraduates?)|penultimate[- ]year|(due to )?graduate in 2027|for 2027 start)\b/i.test(text),
  };
}
