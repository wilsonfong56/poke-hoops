// Search-engine and preview crawlers that run the page's JavaScript and so would call /api/visit like a browser.
// Googlebot renders every page it indexes, each time as a fresh browser with a new player id: on 2026-10-17 it was
// 14 of the day's 26 visit calls. Visits from these user agents aren't counted, so `npm run stats` shows people.
// Real browsers' user agents contain none of these words (the Google app on iPhone says "GSA/", not "Google").
const CRAWLER = /bot\b|bot\/|crawler|spider|slurp|google|bingpreview|facebookexternalhit|headlesschrome|lighthouse|pingdom|uptime/i;

export function isCrawler(userAgent: string | null): boolean {
  return !userAgent || CRAWLER.test(userAgent);
}
