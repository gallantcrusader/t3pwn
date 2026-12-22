import type { ReactNode } from "react";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export interface SwarmTab<Value extends string> {
  readonly value: Value;
  readonly label: ReactNode;
  /** Read in place of the label, when the label carries a count. */
  readonly ariaLabel?: string | undefined;
}

/** A switch between views of one page, announced as a list of tabs. */
export function SwarmTabs<Value extends string>({
  label,
  value,
  onChange,
  tabs,
}: {
  readonly label: string;
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  readonly tabs: ReadonlyArray<SwarmTab<Value>>;
}) {
  return (
    <ToggleGroup
      role="tablist"
      aria-label={label}
      value={[value]}
      onValueChange={(next) => {
        // Pressing the selected tab again reports no value; the tab stays selected.
        const picked = tabs.find((tab) => tab.value === next[0]);
        if (picked !== undefined) onChange(picked.value);
      }}
    >
      {tabs.map((tab) => (
        <Toggle
          key={tab.value}
          value={tab.value}
          role="tab"
          aria-selected={tab.value === value}
          aria-pressed={undefined}
          {...(tab.ariaLabel === undefined ? {} : { "aria-label": tab.ariaLabel })}
        >
          {tab.label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
