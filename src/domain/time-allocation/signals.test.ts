// @vitest-environment node
import { describe, expect, it } from "vitest";
import { leisureLabel } from "./leisure";
import { extractSignals, historyKeys } from "./signals";
import { row } from "./test-fixtures";

const signals = (activity: string, document?: string) =>
  extractSignals(row("09:00", activity, document));

describe("signals", () => {
  it("reads Slack channels and direct messages", () => {
    expect(signals("Slack", "atlas-dev (Channel) - Example Co - Slack")).toMatchObject({
      channel: "atlas-dev",
      isDirectMessage: false,
    });
    expect(signals("Slack", "Slack | #atlas-dev | Example Co").channel).toBe("atlas-dev");
    expect(signals("Slack", "Sam (DM) - Example Co - Slack")).toMatchObject({
      channel: "sam",
      isDirectMessage: true,
    });
  });

  it("reads Teams conversations", () => {
    expect(signals("Microsoft Teams", "Chat | Sam | Microsoft Teams")).toMatchObject({
      channel: "sam",
      isDirectMessage: true,
    });
    expect(signals("Microsoft Teams", "Atlas rollout | Microsoft Teams")).toMatchObject({
      channel: "atlas rollout",
      isDirectMessage: false,
    });
  });

  it("reads GitHub repositories and open files", () => {
    expect(
      signals("github.com", "Fix login · Pull Request #12 · demo-org/atlas-app"),
    ).toMatchObject({ domain: "github.com", repo: "atlas-app", repoSlug: "demo-org/atlas-app" });
    expect(signals("Cursor", "engine.ts — atlas-app — Cursor")).toMatchObject({
      app: "cursor",
      file: "engine.ts",
      repo: "atlas-app",
      genericTool: false,
    });
  });

  it("marks meetings and generic tools", () => {
    expect(signals("meet.google.com", "Meet - Atlas planning").meeting).toBe(true);
    expect(signals("zoom.us", "Zoom Meeting").meeting).toBe(true);
    for (const tool of ["Claude", "T3 Code", "Terminal", "iTerm2", "Cursor"]) {
      expect(signals(tool).genericTool).toBe(true);
    }
  });

  it("treats anything not marked as a channel as possibly naming people", () => {
    const isPrivate = (activity: string, title: string) =>
      signals(activity, title).isPrivateConversation;
    expect(isPrivate("Slack", "atlas-dev (Channel) - Example Co - Slack")).toBe(false);
    expect(isPrivate("Slack", "Slack | #atlas-dev | Example Co")).toBe(false);
    expect(isPrivate("Slack", "Slack | Sam | Example Co")).toBe(true);
    expect(isPrivate("Microsoft Teams", "Teams and Channels | General | Microsoft Teams")).toBe(
      false,
    );
    expect(isPrivate("Microsoft Teams", "Atlas rollout | Microsoft Teams")).toBe(true);
    expect(isPrivate("WhatsApp", "Sam")).toBe(true);
    expect(isPrivate("linear.app", "ATL-1")).toBe(false);
  });

  it("keeps generic apps out of what history learns from", () => {
    expect(historyKeys(signals("Claude"))).toEqual([]);
    expect(historyKeys(signals("Slack", "atlas-dev (Channel) - Example Co - Slack"))).toEqual([
      "channel:atlas-dev",
    ]);
    expect(historyKeys(signals("linear.app", "ATL-12"))).toEqual(["domain:linear.app"]);
  });

  it("hashes private conversation names in history keys and keeps nothing else of them", () => {
    const direct = historyKeys(signals("Slack", "Priya Quill (DM) - Example Co - Slack"));
    expect(direct).toEqual([expect.stringMatching(/^channel:private:[0-9a-f]+$/)]);
    expect(historyKeys(signals("Slack", "Priya Quill (DM) - Example Co - Slack"))).toEqual(direct);
    expect(historyKeys(signals("Slack", "Noor Vale (DM) - Example Co - Slack"))).not.toEqual(
      direct,
    );
    expect(
      historyKeys(signals("WhatsApp", "Priya https://priyaquill.example github.com/priya/quill")),
    ).toEqual(["app:whatsapp"]);
  });

  it("detects leisure, but not meetings or work categories", () => {
    const label = (activity: string, category: string) => {
      const value = row("09:00", activity, "No Details", { category });
      return leisureLabel(value, extractSignals(value));
    };
    expect(label("youtube.com", "Video")).toBe("youtube.com");
    expect(label("amazon.com", "General Shopping")).toBe("amazon.com");
    expect(label("console.aws.amazon.com", "General Software Development")).toBeNull();
    expect(label("developers.facebook.com", "General Software Development")).toBeNull();
    expect(label("desjardins.com", "Uncategorized")).toBe("desjardins.com");
    expect(label("some-site.example", "General News & Opinion")).toBe("General News & Opinion");
    expect(label("zoom.us", "Video Conferencing")).toBeNull();
    expect(label("linear.app", "Project Management")).toBeNull();
  });
});
