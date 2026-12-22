import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AiProposal } from "../domain/types";
import { ProposalList } from "./ProposalList";

const proposal = (index: number, createdAt: string): AiProposal => ({
  id: `p${index}`,
  messageId: "m1",
  type: "commitment",
  payloadJson: JSON.stringify({ statement: `Engagement ${index}` }),
  status: "pending",
  appliedEntityId: null,
  decidedAt: null,
  createdAt,
});

const decisions = { accept: vi.fn(), dismiss: vi.fn(), isApplying: () => false };

describe("ProposalList", () => {
  it("shows three suggestions and the rest behind Voir plus", () => {
    const now = new Date().toISOString();
    render(
      <ProposalList
        surface="pulse"
        proposals={[1, 2, 3, 4, 5].map((index) => proposal(index, now))}
        decisions={decisions}
      />,
    );
    expect(screen.queryByText("Engagement 4")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Voir plus (2)" }));
    expect(screen.getByText("Engagement 5")).toBeInTheDocument();
  });

  it("hides a suggestion whose date passed while the surface stayed open", () => {
    const { container } = render(
      <ProposalList
        surface="pulse"
        proposals={[proposal(1, "2020-01-01T10:00:00.000Z")]}
        decisions={decisions}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
