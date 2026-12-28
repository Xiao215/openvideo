interface StudioSwitchProps {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
  testId?: string;
  disabled?: boolean;
}

export function StudioSwitch({
  checked,
  onChange,
  ariaLabel,
  testId,
  disabled = false,
}: StudioSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      className={`studio-switch ${checked ? "checked" : ""}`}
      onClick={() => {
        if (disabled) return;
        onChange();
      }}
    >
      <span className="studio-switch-thumb" />
    </button>
  );
}
