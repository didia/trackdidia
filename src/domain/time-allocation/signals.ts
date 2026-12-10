/**
 * What one RescueTime row says about the work: app, website, window title, chat channel, GitHub
 * repository, open file, meeting.
 */
import { hashString } from "../../lib/hash";
import type { ActivityRow } from "./types";

export interface RowSignals {
  app: string | null;
  domain: string | null;
  title: string | null;
  /** Slack channel or Teams conversation. */
  channel: string | null;
  isDirectMessage: boolean;
  /**
   * The title may name people: a direct message, a conversation not marked as a channel, or a
   * personal messaging app. Such titles never leave the machine.
   */
  isPrivateConversation: boolean;
  repo: string | null;
  repoSlug: string | null;
  file: string | null;
  meeting: boolean;
  /** A tool that says nothing about the project by itself (Claude, terminal, bare editor). */
  genericTool: boolean;
}

const DOMAIN_PATTERN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
// `.app` is a real top-level domain (linear.app), so it is not excluded here.
const NOT_DOMAIN_SUFFIX = /\.(?:exe|ts|tsx|js|jsx|py|rs|md|json)$/i;
const EDITORS =
  /^(?:visual studio code|code|cursor|zed|xcode|intellij idea|webstorm|pycharm|rustrover|sublime text|vim|nvim|neovim|emacs|windsurf|android studio)\b/i;
const GENERIC_TOOLS =
  /^(?:claude|claude code|t3 code(?: \(.*\))?|codex|chatgpt|terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper)$/i;
const GENERIC_TOOL_DOMAINS = new Set(["claude.ai", "chatgpt.com", "chat.openai.com"]);
const CODE_FILE =
  /^[\w.@+-]+\.(?:ts|tsx|js|jsx|mjs|cjs|rs|py|go|rb|java|kt|swift|c|h|cpp|cs|php|sql|css|scss|html|vue|svelte|json|toml|yaml|yml|md|sh|tf|proto)$/i;
const TITLE_SEPARATOR = /\s+(?:—|–|-|\||·)\s+/;
const NO_DETAILS = /^(?:no details|n\/a|-)?$/i;

const MESSAGING_APPS = new Set([
  "messages",
  "whatsapp",
  "signal",
  "telegram",
  "discord",
  "messenger",
]);
const MESSAGING_DOMAINS = new Set([
  "web.whatsapp.com",
  "messenger.com",
  "web.telegram.org",
  "discord.com",
  "messages.google.com",
]);
const MARKED_CHANNEL = /\((?:channel|canal)\)|(?:^|\|\s*)#|^teams and channels\b/i;

const clean = (value: string): string =>
  value
    .replace(/^[●•*!]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();

const domainFromUrl = (text: string): string | null => {
  const match = /\bhttps?:\/\/([a-z0-9.-]+\.[a-z]{2,})/i.exec(text);
  return match ? match[1].toLowerCase().replace(/^www\./, "") : null;
};

const slackConversation = (title: string): { channel: string | null; isDirectMessage: boolean } => {
  const segments = title
    .split(TITLE_SEPARATOR)
    .map(clean)
    .filter((segment) => segment && !/^slack$/i.test(segment));
  let first = segments[0];
  if (!first) return { channel: null, isDirectMessage: false };
  const isDirectMessage = /\((?:dm|direct message|message direct)\)/i.test(first);
  first = clean(first.replace(/\((?:channel|dm|direct message|message direct|canal)\)/gi, ""));
  first = first.replace(/^#/, "");
  if (!first || /^(?:threads|activity|dms|home|search|huddle)$/i.test(first)) {
    return { channel: null, isDirectMessage: false };
  }
  return { channel: first.toLowerCase(), isDirectMessage };
};

const teamsConversation = (title: string): { channel: string | null; isDirectMessage: boolean } => {
  const segments = title
    .split(/\s*\|\s*/)
    .map(clean)
    .filter((segment) => segment && !/^microsoft teams.*$/i.test(segment));
  const isDirectMessage = /^chat$/i.test(segments[0] ?? "");
  const rest = segments.filter(
    (segment) =>
      !/^(?:chat|teams and channels|calendar|calendrier|activity|activité|conversation|meeting|réunion)$/i.test(
        segment,
      ),
  );
  return rest[0]
    ? { channel: rest[0].toLowerCase(), isDirectMessage }
    : { channel: null, isDirectMessage: false };
};

const githubRepo = (title: string, onGithub: boolean): { name: string; slug: string } | null => {
  const url = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?=[/\s?#]|$)/i.exec(title);
  if (url) return { name: url[2].toLowerCase(), slug: `${url[1]}/${url[2]}`.toLowerCase() };
  if (!onGithub && !/github/i.test(title)) return null;
  // "Title · Pull Request #12 · owner/repo", "GitHub - owner/repo: description", "owner/repo: ...".
  const match =
    /(?:·\s*|GitHub\s*-\s*|^)([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9._-]+)(?=\s*(?:[:·|—–]|\s-\s|$))/.exec(
      title,
    );
  if (!match) return null;
  return { name: match[2].toLowerCase(), slug: `${match[1]}/${match[2]}`.toLowerCase() };
};

const editorContext = (title: string): { file: string | null; workspace: string | null } => {
  const segments = title
    .split(TITLE_SEPARATOR)
    .map(clean)
    .filter((segment) => segment && !EDITORS.test(segment));
  let file: string | null = null;
  let workspace: string | null = null;
  for (const segment of segments) {
    const base = segment.split("/").pop() ?? segment;
    if (!file && CODE_FILE.test(base)) {
      file = base.toLowerCase();
      continue;
    }
    if (!workspace && /^[\w.-]+$/.test(segment)) {
      workspace = segment.toLowerCase();
    }
  }
  return { file, workspace };
};

export const extractSignals = (row: ActivityRow): RowSignals => {
  const activity = clean(row.activity);
  const rawTitle = clean(row.document);
  const title = NO_DETAILS.test(rawTitle) ? null : rawTitle;
  const isDomain = DOMAIN_PATTERN.test(activity) && !NOT_DOMAIN_SUFFIX.test(activity);
  const domain = isDomain
    ? activity.toLowerCase().replace(/^www\./, "")
    : title
      ? domainFromUrl(title)
      : null;
  const app = isDomain || !activity ? null : activity.toLowerCase();

  const isSlack = app === "slack" || domain === "slack.com" || domain === "app.slack.com";
  const isTeams = app === "microsoft teams" || domain === "teams.microsoft.com";
  const conversation =
    title && isSlack
      ? slackConversation(title)
      : title && isTeams
        ? teamsConversation(title)
        : { channel: null, isDirectMessage: false };

  const github = title ? githubRepo(title, domain === "github.com") : null;
  const isEditor = app !== null && EDITORS.test(app);
  const editor = title && isEditor ? editorContext(title) : { file: null, workspace: null };

  const meeting =
    domain === "meet.google.com" ||
    app === "zoom.us" ||
    app === "zoom" ||
    (domain?.endsWith("zoom.us") ?? false) ||
    (isTeams && /\b(?:meeting|réunion|call|appel)\b/i.test(title ?? ""));

  const repo = github?.name ?? editor.workspace;
  const genericTool =
    (app !== null && (GENERIC_TOOLS.test(app) || (isEditor && !repo))) ||
    (domain !== null && GENERIC_TOOL_DOMAINS.has(domain));

  const isPrivateConversation =
    conversation.isDirectMessage ||
    ((isSlack || isTeams) && title !== null && !MARKED_CHANNEL.test(title)) ||
    (app !== null && MESSAGING_APPS.has(app)) ||
    (domain !== null && MESSAGING_DOMAINS.has(domain));

  return {
    app,
    domain,
    title,
    channel: conversation.channel,
    isDirectMessage: conversation.isDirectMessage,
    isPrivateConversation,
    repo,
    repoSlug: github?.slug ?? null,
    file: editor.file,
    meeting,
    genericTool,
  };
};

/** Apps and sites that host any project's work: their history would only mislead. */
const UNSPECIFIC_APPS = new Set([
  "google chrome",
  "safari",
  "firefox",
  "arc",
  "brave browser",
  "microsoft edge",
  "finder",
  "mail",
  "microsoft outlook",
  "slack",
  "microsoft teams",
  "zoom",
  "zoom.us",
  "notes",
  "preview",
  "system settings",
  "system preferences",
  "calendar",
  "visual studio code",
  "code",
  "cursor",
  "zed",
  "xcode",
]);
const UNSPECIFIC_DOMAINS = new Set([
  "google.com",
  "github.com",
  "mail.google.com",
  "calendar.google.com",
  "meet.google.com",
  "docs.google.com",
  "drive.google.com",
  "claude.ai",
  "chatgpt.com",
  "zoom.us",
  "teams.microsoft.com",
  "app.slack.com",
  "slack.com",
  "outlook.office.com",
  "outlook.live.com",
  "localhost",
  "newtab",
]);
const UNSPECIFIC_FILES =
  /^(?:index\.[a-z]+|main\.[a-z]+|mod\.rs|lib\.rs|package\.json|tsconfig\.json|cargo\.toml|readme\.md|agents\.md|claude\.md)$/i;

/** Stands in for anything read from a private conversation in what gets stored. */
export const PRIVATE_CONVERSATION_DETAIL = "conversation privée";

const PRIVATE_CHANNEL_PREFIX = "channel:private:";

/** A hashed key identifies a conversation for history, but says nothing a user could read. */
export const isPrivateChannelKey = (key: string): boolean => key.startsWith(PRIVATE_CHANNEL_PREFIX);

const channelKey = (channel: string, isPrivate: boolean): string =>
  isPrivate ? `${PRIVATE_CHANNEL_PREFIX}${hashString(channel).toString(16)}` : `channel:${channel}`;

/**
 * Signal keys of a row, most specific first. Only specific ones: used to learn from history.
 * They are stored with confirmed entries and outlive the title retention, so a private
 * conversation's name is hashed and nothing else is taken from its title.
 */
export const historyKeys = (signals: RowSignals): string[] => {
  const keys: string[] = [];
  const isPrivate = signals.isPrivateConversation;
  // In an app (not a website), the domain can only have come from the title.
  const domainFromPrivateTitle = isPrivate && signals.app !== null;
  if (signals.file && !UNSPECIFIC_FILES.test(signals.file)) keys.push(`file:${signals.file}`);
  if (signals.repo && !isPrivate) keys.push(`repo:${signals.repo}`);
  if (signals.channel) keys.push(channelKey(signals.channel, isPrivate));
  if (signals.domain && !domainFromPrivateTitle && !UNSPECIFIC_DOMAINS.has(signals.domain))
    keys.push(`domain:${signals.domain}`);
  if (signals.app && !UNSPECIFIC_APPS.has(signals.app) && !GENERIC_TOOLS.test(signals.app)) {
    keys.push(`app:${signals.app}`);
  }
  return keys;
};
