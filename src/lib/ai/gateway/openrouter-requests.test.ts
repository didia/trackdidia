/**
 * Pins what every AI call path sends to OpenRouter. The snapshot was recorded before the calls
 * moved behind the gateway, so a change here is a change in what leaves the machine.
 */
import { defaultAppSettings } from "../../../domain/daily-entry";
import type { AppSettings } from "../../../domain/types";
import type { DayProposal } from "../../../domain/time-allocation/types";
import { askAiResidue } from "../../time-allocation/ai-residue";
import { suggestInvoiceSplits } from "../finance-invoice-split";
import { extractStatementWithAi } from "../finance-statement-extraction";
import { GatewayAiProvider } from "../structured-provider";
import type { AiStructuredRequest } from "../provider";

const chatCompletion = vi.fn();
vi.mock("../openrouter-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../openrouter-client")>()),
  chatCompletion: (...args: unknown[]) => chatCompletion(...args),
}));

const settings: AppSettings = {
  ...defaultAppSettings(),
  aiEnabled: true,
  aiApiKey: "test-key",
  aiModel: "vendor/default-model",
  aiMaxTokens: 4_096,
  aiTimeoutMs: 20_000,
};

const lastRequest = (): unknown =>
  chatCompletion.mock.calls[chatCompletion.mock.calls.length - 1][0];

beforeEach(() => {
  chatCompletion.mockReset();
  chatCompletion.mockResolvedValue({
    text: '{"suggestions":[]}',
    usage: { tokensPrompt: 1, tokensCompletion: 1 },
    finishReasons: ["stop"],
  });
});

const surfaces = [
  { surface: "coach_pulse", stance: "open", snapshot: { previousDay: null } },
  { surface: "weekly_synthesis", snapshot: { week: "w" } },
  { surface: "monthly_synthesis", snapshot: { goals: [{ goalId: "g1" }] } },
  { surface: "goal_pacing", snapshot: { goals: [{ goalId: "g1" }] } },
  { surface: "mid_week_steering", snapshot: { actionableKeys: ["sleep"] } },
  {
    surface: "pastor_verse",
    snapshot: { catalog: [{ id: "v1" }], blockedVerseIds: [], offListAllowed: false },
  },
  { surface: "finance_categorization", snapshot: { allowedCategories: [{ id: "c1", name: "C" }] } },
];

describe("OpenRouter requests", () => {
  it.each(surfaces)("structured surface $surface", async (input) => {
    await new GatewayAiProvider().generateStructured({
      ...input,
      settings,
      memoryBlock: "memory",
      repairHint: "hint",
    } as unknown as AiStructuredRequest);

    expect(lastRequest()).toMatchSnapshot();
  });

  it("uses the surface model when one is set", async () => {
    await new GatewayAiProvider().generateStructured({
      ...surfaces[1],
      settings: { ...settings, aiSurfaceModels: { weekly_synthesis: "  vendor/weekly  " } },
    } as unknown as AiStructuredRequest);

    expect(lastRequest()).toMatchObject({ model: "vendor/weekly" });
  });

  it("statement extraction", async () => {
    await extractStatementWithAi("Statement date 2026-09-17\nTotal balance 10.00", settings);

    expect(lastRequest()).toMatchSnapshot();
  });

  it.each([
    { kind: "text", text: "Total 10.00" },
    { kind: "image", dataUrl: "data:image/png;base64,AAAA" },
  ] as const)("invoice split from $kind", async (input) => {
    await suggestInvoiceSplits(input, { amountMinor: -1_000, currency: "CAD" }, [], settings);

    expect(lastRequest()).toMatchSnapshot();
  });

  it("time allocation residue ignores surface models", async () => {
    const proposal = {
      review: [{ minutes: 30, onScreen: [], suggestion: null, slotStarts: ["09:00"] }],
    } as unknown as DayProposal;

    await askAiResidue(
      {
        ...settings,
        timeAllocationAiEnabled: true,
        aiSurfaceModels: { finance_categorization: "vendor/finance" },
      },
      proposal,
      [],
    );

    expect(lastRequest()).toMatchSnapshot();
  });
});
