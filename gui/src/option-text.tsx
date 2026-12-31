/** What a card's button says: the option, and under it a line about it when it has one, such as an agent's record. */
import React from "react";
import type { CardOption } from "../../src/core/types.js";

export function OptionText({ option }: { option: CardOption }): React.ReactElement {
  if (!option.detail) return <>{option.label}</>;
  return (
    <span className="option-text">
      <span>
        {option.label}
        {option.lead && <span className="option-lead"> Best record</span>}
      </span>{" "}
      <span className="option-detail">{option.detail}</span>
    </span>
  );
}
