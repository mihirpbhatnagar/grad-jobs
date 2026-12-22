// Is this employer a sport organisation? The hand list the app's For You uses, plus the sport
// watch list. Wider entry-level job titles count at these employers.
import { isSportsEmployer } from "../../src/lib/matching.ts";
import { SPORT_EMPLOYERS } from "../data/sportEmployers.ts";
import { companyKey } from "./normalise.ts";

// "Leyton Orient", "Leyton Orient FC" and "Leyton Orient Football Club" are one club.
const CLUB_WORDS = /\b(the|football club|rugby football club|rugby club|county cricket club|cricket club|afc|fc|rfc|ccc|rlfc)\b/g;
const sportKey = (name: string) => companyKey(name).replace(CLUB_WORDS, " ").replace(/\s+/g, " ").trim();
const keys = new Set(SPORT_EMPLOYERS.flatMap((e) => [companyKey(e.name), sportKey(e.name)]).filter((k) => k.length >= 4));
export const isSportEmployerName = (name: string | null | undefined): boolean => !!name && (keys.has(companyKey(name)) || keys.has(sportKey(name)) || isSportsEmployer(name));
