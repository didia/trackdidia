import quotes from "../../quotes.json";
import { t } from "../i18n";
import { toLocalDateString } from "./date";
import { hashString } from "./hash";

type Quote = {
  quote: string;
  author: string;
  language: string;
  category: string;
};

// The app is in French; the English entries stay in the file but are not shown.
const quoteList = (quotes as Quote[]).filter((quote) => quote.language === "fr");

export const getQuoteOfTheDay = (date = new Date(), favorites: readonly string[] = []) => {
  if (quoteList.length === 0) {
    return {
      quote: t("quoteFallback", { ns: "common" }),
      author: "Trackdidia",
      language: "fr",
      category: "fallback",
    };
  }

  // A favourite comes back three times as often as the others.
  const liked = quoteList.filter((entry) => favorites.includes(entry.quote));
  const pool = [...quoteList, ...liked, ...liked];

  return pool[hashString(toLocalDateString(date)) % pool.length];
};
