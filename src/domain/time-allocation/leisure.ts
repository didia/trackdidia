/** Personal and leisure activity is left unassigned unless a rule or a correction says otherwise. */
import type { RowSignals } from "./signals";
import type { ActivityRow } from "./types";

const LEISURE_CATEGORY =
  /\b(?:video|social network(?:ing)?|entertainment|shopping|games?|gaming|news|sports?|music|movies?|dating|banking|personal finance|photos?|comics?|humor|travel)\b/i;
/** Categories that share a word with leisure but are work. */
const WORK_CATEGORY = /conferenc|meeting|editing|design|development|programming|instant message/i;

const LEISURE_DOMAINS = [
  "youtube.com",
  "netflix.com",
  "primevideo.com",
  "disneyplus.com",
  "crave.ca",
  "tou.tv",
  "twitch.tv",
  "tiktok.com",
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "reddit.com",
  "snapchat.com",
  "pinterest.com",
  "spotify.com",
  "espn.com",
  "rds.ca",
  "tsn.ca",
  "nba.com",
  "nhl.com",
  "nfl.com",
  "amazon.com",
  "amazon.ca",
  "ebay.com",
  "ebay.ca",
  "aliexpress.com",
  "walmart.ca",
  "bestbuy.ca",
  "desjardins.com",
  "bnc.ca",
  "rbcroyalbank.com",
  "td.com",
  "bmo.com",
  "scotiabank.com",
  "cibc.com",
  "tangerine.ca",
  "wealthsimple.com",
  "paypal.com",
];

/** Work consoles that live under a leisure domain (AWS, developer and business portals). */
const WORK_SUBDOMAIN = /(?:^|\.)aws\.amazon\.com$|^(?:developers?|business|partners)\./;

const LEISURE_APPS = new Set(["netflix", "spotify", "music", "tv", "steam", "apple tv"]);

export const matchesDomain = (domain: string, pattern: string): boolean =>
  domain === pattern || domain.endsWith(`.${pattern}`);

/** Null for work; otherwise a short label saying what made it leisure. */
export const leisureLabel = (row: ActivityRow, signals: RowSignals): string | null => {
  if (signals.meeting) return null;
  if (signals.domain && !WORK_SUBDOMAIN.test(signals.domain)) {
    const match = LEISURE_DOMAINS.find((domain) => matchesDomain(signals.domain as string, domain));
    if (match) return match;
  }
  if (signals.app && LEISURE_APPS.has(signals.app)) return signals.app;
  if (LEISURE_CATEGORY.test(row.category) && !WORK_CATEGORY.test(row.category)) {
    return row.category;
  }
  return null;
};
