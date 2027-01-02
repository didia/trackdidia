/**
 * RENPHO Health cloud protocol facts. There is no official API: these come from public
 * reverse-engineering notes (https://github.com/danvaneijck/renpho-api, docs/endpoints.md). The
 * implementation in this folder is TrackDidia's own.
 */
export const RENPHO_API_BASE = "https://cloud.renpho.com";

/**
 * Not a secret of ours or of the user: it is the fixed key every copy of the RENPHO app uses to wrap
 * its payloads, published in the notes above. Confidentiality comes from HTTPS, not from it.
 */
export const RENPHO_PAYLOAD_KEY = "ed*wijdi$h6fe3ew";

/**
 * The gateway picks the payload key from this header. The key above only works for versions below
 * 8.0.0 (anything newer, or no header, answers code -114), so this is not a version to keep fresh.
 */
export const RENPHO_APP_VERSION = "6.6.0";
export const RENPHO_PLATFORM = "android";

export const RENPHO_PATHS = {
  login: "renpho-aggregation/user/login",
  tables: "renpho-aggregation/device/countV2",
  /** Scales without impedance sensors, and older accounts. */
  scaleRows: "RenphoHealth/scale/queryAllMeasureDataList",
  /** Body-composition scales. */
  compositionRows: "RenphoHealth/scale/queryBodyCompositionMeasureData",
  friends: "RenphoHealth/app/friend/friendsList",
  friendTrend: "RenphoHealth/app/friend/measure/trendV2",
} as const;

/** Rows are spread over `measurements_info_0` … `measurements_info_23` by `user id % 24`. */
export const RENPHO_TABLE_COUNT = 24;
export const RENPHO_PAGE_SIZE = 50;
/** Safety bound: reaching it fails the fetch instead of passing a cut history off as complete. */
export const RENPHO_MAX_PAGES = 400;
