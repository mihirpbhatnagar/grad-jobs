// Sport employers whose own careers pages are read every day (Mihir, 22 Dec 2026: "at least
// 1000 employer pages in sport"). Their entry-level jobs rarely say "graduate", so the wider
// entry-level title rule applies to them (see isEntryTitle in scripts/lib/tags.ts).
// Built on 22 Dec 2026; add a line to watch another employer, then run scripts/sport-watch.ts.
// careers: the vacancies page or hiring system, when known; otherwise it is found from the website.
// The first two are sport job sites that allow reading (the EFL clubs' shared hiring site and
// UK Sport's "Jobs in sport" board): each advert there names its own club or organisation.
// McLaren is left out on purpose: its careers site asks not to be read by programs.
export type SportEmployer = { name: string; domain: string; category: string; careers?: string };
export const SPORT_EMPLOYERS: SportEmployer[] = [
  { name: "EFL clubs", domain: "irecruit.efl.com", category: "job-site", careers: "https://irecruit.efl.com/live-jobs.xml" },
  { name: "UK Sport jobs board", domain: "uksport.gov.uk", category: "job-site", careers: "uksport:jobs-in-sport" },
  { name: "Everton Football Club", domain: "evertonfc.com", category: "football-club", careers: "https://careers.evertonfc.com/" },
  { name: "IMG", domain: "img.com", category: "agency", careers: "https://wwecorp.wd5.myworkdayjobs.com/IMG" },
  { name: "Mercedes-AMG F1", domain: "mercedesamgf1.com", category: "motorsport", careers: "https://www.mercedesamgf1.com/sitemap.xml" },
  { name: "Sport England", domain: "sportengland.org", category: "governing-body", careers: "https://jobs.sportengland.org/vacancies/vacancy-search-results.aspx" },
  { name: "Lawn Tennis Association", domain: "lta.org.uk", category: "governing-body", careers: "https://careers.lta.org.uk/live-jobs.xml" },
  { name: "Liverpool Football Club", domain: "liverpoolfc.com", category: "football-club", careers: "https://jobsearch.liverpoolfc.com/jobs/search" },
  { name: "Frasers Group", domain: "frasers.group", category: "retail", careers: "https://jobs.smartrecruiters.com/FrasersGroup" },
  { name: "The Gym Group", domain: "thegymgroup.com", category: "leisure-fitness", careers: "https://thegymgroup.wd3.myworkdayjobs.com/TGG_External_Career_Site" },
  { name: "New Balance", domain: "newbalance.co.uk", category: "brand", careers: "https://jobs.newbalance.com/global/en/sitemap.xml" },
  { name: "Under Armour", domain: "underarmour.co.uk", category: "brand", careers: "https://careers.underarmour.com/sitemap.xml" },
  { name: "adidas", domain: "adidas.co.uk", category: "brand", careers: "https://jobs.adidas-group.com/sitemap.xml" },
  { name: "Premier League", domain: "premierleague.com", category: "football-body", careers: "https://premierleague.pinpointhq.com/" },
  { name: "Two Circles", domain: "twocircles.com", category: "agency", careers: "https://apply.workable.com/twocircles/" },
  { name: "Gymshark", domain: "gymshark.com", category: "brand", careers: "https://boards.greenhouse.io/gymshark" },
  { name: "Pentland Brands", domain: "pentland.com", category: "brand", careers: "https://careers.pentland.com/sitemap.xml" },
  { name: "Manchester United", domain: "manutd.com", category: "football-club", careers: "https://manutd-careers.pinpointhq.com/" },
  { name: "Arsenal Football Club", domain: "arsenal.com", category: "football-club", careers: "https://careers.arsenal.com/jobs" },
  { name: "Chelsea Football Club", domain: "chelseafc.com", category: "football-club", careers: "https://secure.workforceready.eu/ta/6189861.careers?CareersSearch" },
  { name: "Tottenham Hotspur", domain: "tottenhamhotspur.com", category: "football-club", careers: "https://ce0812li.webitrent.com/ce0812li_webrecruitment/wrd/run/etrec179gf.open" },
  { name: "City Football Group", domain: "cityfootballgroup.com", category: "football-club", careers: "https://careers.cityfootballgroup.com/sitemap.xml" },
  { name: "DAZN", domain: "dazn.com", category: "media-data", careers: "https://dazn.pinpointhq.com/" },
  { name: "Everyone Active", domain: "everyoneactive.com", category: "leisure-fitness", careers: "https://ce0103li.webitrent.com/ce0103li_webrecruitment/wrd/run/ETREC179GF.open?WVID=553191" },
  { name: "Wasserman", domain: "teamwass.com", category: "agency", careers: "https://teamwass.wd5.myworkdayjobs.com/WassermanCareers" },
  { name: "CAA", domain: "caa.com", category: "agency", careers: "https://caa.wd1.myworkdayjobs.com/Careers" },
  { name: "Formula 1", domain: "formula1.com", category: "motorsport", careers: "https://formulaone.wd3.myworkdayjobs.com/F1" },
  { name: "Alpine F1 Team", domain: "alpinef1.com", category: "motorsport", careers: "https://alliancewd.wd3.myworkdayjobs.com/alpine-racing-careers" },
  { name: "Formula E", domain: "fiaformulae.com", category: "motorsport", careers: "https://careers.fiaformulae.com/jobs" },
  { name: "Pitch International", domain: "pitchinternational.com", category: "agency", careers: "https://careers.pitchinternational.com/jobs" },
  { name: "Stats Perform", domain: "statsperform.com", category: "media-data", careers: "https://statsperform.teamtailor.com/jobs" },
  { name: "M&C Saatchi", domain: "mcsaatchi.com", category: "agency", careers: "https://careers.mcsaatchi.com/jobs" },
  { name: "Legends Global", domain: "legendsglobal.com", category: "venue-event", careers: "https://eujobs.legendsglobal.com/jobs" },
  { name: "Cadillac F1 Team", domain: "cadillacf1team.com", category: "motorsport", careers: "https://apply.workable.com/cadillacf1team/" },
  { name: "Right Formula", domain: "rightformula.com", category: "agency", careers: "https://jobs.lever.co/rightformula" },
  { name: "Rugby Football Union", domain: "englandrugby.com", category: "rugby", careers: "https://ecer.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1" },
  { name: "Red Bull Racing", domain: "redbullracing.com", category: "motorsport", careers: "https://iagtme.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_2" },
  { name: "Sportradar", domain: "sportradar.com", category: "media-data", careers: "https://jobs.smartrecruiters.com/Sportradar" },
  { name: "Genius Sports", domain: "geniussports.com", category: "media-data", careers: "https://boards.greenhouse.io/geniussports" },
  { name: "Catapult Sports", domain: "catapult.com", category: "media-data", careers: "https://boards.greenhouse.io/catapultsports" },
  { name: "Goodwood", domain: "goodwood.com", category: "motorsport", careers: "https://www.alljobspro.com/goodwood/careers" },
  { name: "The Football Association", domain: "thefa.com", category: "football-body", careers: "https://careers.thefa.com/" },
  { name: "Sheffield United", domain: "sufc.co.uk", category: "football-club", careers: "https://www.sufc.co.uk/club/vacancies" },
  { name: "Leicester City", domain: "lcfc.com", category: "football-club", careers: "https://www.lcfc.com/careers-vacancies" },
  { name: "The Jockey Club", domain: "thejockeyclub.co.uk", category: "racing", careers: "https://careers.thejockeyclub.co.uk/" },
  { name: "Commonwealth Games England", domain: "teamengland.org", category: "governing-body", careers: "https://teamengland.org/jobs-and-volunteering" },
  { name: "ATP Tour", domain: "atptour.com", category: "federation", careers: "https://atptourinc.careers.hibob.com/jobs" },
];
