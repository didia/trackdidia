import "i18next";
import type commitments from "../locales/fr/commitments.json";
import type common from "../locales/fr/common.json";
import type nav from "../locales/fr/nav.json";
import type today from "../locales/fr/today.json";
import type morning from "../locales/fr/morning.json";
import type evening from "../locales/fr/evening.json";
import type history from "../locales/fr/history.json";
import type journal from "../locales/fr/journal.json";
import type gtd from "../locales/fr/gtd.json";
import type pomodoro from "../locales/fr/pomodoro.json";
import type recurrences from "../locales/fr/recurrences.json";
import type reprise from "../locales/fr/reprise.json";
import type reviews from "../locales/fr/reviews.json";
import type goals from "../locales/fr/goals.json";
import type settings from "../locales/fr/settings.json";
import type assistant from "../locales/fr/assistant.json";
import type coach from "../locales/fr/coach.json";
import type metrics from "../locales/fr/metrics.json";
import type principles from "../locales/fr/principles.json";
import type notifications from "../locales/fr/notifications.json";
import type relativeTime from "../locales/fr/relativeTime.json";
import type insights from "../locales/fr/insights.json";
import type relationship from "../locales/fr/relationship.json";
import type finance from "../locales/fr/finance.json";
import type sync from "../locales/fr/sync.json";
import type timeAllocation from "../locales/fr/timeAllocation.json";
import type weight from "../locales/fr/weight.json";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    returnNull: false;
    resources: {
      commitments: typeof commitments;
      common: typeof common;
      nav: typeof nav;
      today: typeof today;
      morning: typeof morning;
      evening: typeof evening;
      history: typeof history;
      journal: typeof journal;
      gtd: typeof gtd;
      pomodoro: typeof pomodoro;
      recurrences: typeof recurrences;
      reprise: typeof reprise;
      reviews: typeof reviews;
      goals: typeof goals;
      settings: typeof settings;
      coach: typeof coach;
      assistant: typeof assistant;
      metrics: typeof metrics;
      principles: typeof principles;
      notifications: typeof notifications;
      relativeTime: typeof relativeTime;
      insights: typeof insights;
      relationship: typeof relationship;
      finance: typeof finance;
      sync: typeof sync;
      timeAllocation: typeof timeAllocation;
      weight: typeof weight;
    };
  }
}
