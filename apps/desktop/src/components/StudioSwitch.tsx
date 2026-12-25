interface StudioSwitchProps {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
  testId?: string;
}

export function StudioSwitch({
  checked,
  onChange,
  ariaLabel,
  testId,
}: StudioSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-testid={testId}
      className={`studio-switch ${checked ? "checked" : ""}`}
      onClick={onChange}
    >
      <span className="studio-switch-thumb" />
    </button>
  );
}
