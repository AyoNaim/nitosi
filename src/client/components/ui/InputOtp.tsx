import * as React from 'react';
import { OTPInput, OTPInputContext, REGEXP_ONLY_DIGITS } from 'input-otp';
import { Minus } from 'lucide-react';

export interface InputOTPProps {
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  onComplete?: (value: string) => void;
  id?: string;
  'aria-label'?: string;
  'aria-invalid'?: boolean;
  className?: string;
  containerClassName?: string;
}

export function InputOTP({
  value,
  onChange,
  maxLength = 6,
  disabled = false,
  autoFocus = true,
  onComplete,
  id,
  'aria-label': ariaLabel = '6-digit verification code',
  'aria-invalid': ariaInvalid,
  className = '',
  containerClassName = '',
}: InputOTPProps) {
  return (
    <OTPInput
      id={id}
      maxLength={maxLength}
      pattern={REGEXP_ONLY_DIGITS}
      inputMode="numeric"
      autoComplete="one-time-code"
      autoFocus={autoFocus}
      disabled={disabled}
      value={value}
      onChange={onChange}
      onComplete={onComplete}
      aria-label={ariaLabel}
      aria-invalid={ariaInvalid}
      containerClassName={`flex items-center justify-center gap-2 has-[:disabled]:opacity-55 ${containerClassName}`}
      className={`disabled:cursor-not-allowed ${className}`}
      render={({ slots }) => (
        <div className="flex items-center justify-center gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2">
            {slots.slice(0, 3).map((slot, idx) => (
              <InputOTPSlot key={idx} slot={slot} index={idx} invalid={ariaInvalid} />
            ))}
          </div>
          {slots.length > 3 && (
            <>
              <div role="separator" aria-hidden="true" className="text-[#45443F]/60">
                <Minus className="h-3.5 w-3.5" />
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2">
                {slots.slice(3).map((slot, idx) => (
                  <InputOTPSlot key={idx + 3} slot={slot} index={idx + 3} invalid={ariaInvalid} />
                ))}
              </div>
            </>
          )}
        </div>
      )}
    />
  );
}

export function InputOTPGroup({
  className = '',
  children,
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={`flex items-center gap-1.5 ${className}`}>{children}</div>;
}

export function InputOTPSeparator() {
  return (
    <div role="separator" aria-hidden="true" className="text-[#45443F]/60 px-0.5">
      <Minus className="h-3.5 w-3.5" />
    </div>
  );
}

interface SlotViewProps {
  index: number;
  invalid?: boolean;
  slot?: {
    char: string | null;
    placeholderChar: string | null;
    isActive: boolean;
    hasFakeCaret: boolean;
  };
}

export function InputOTPSlot({ index, invalid, slot: directSlot }: SlotViewProps) {
  const inputOTPContext = React.useContext(OTPInputContext);
  const slot = directSlot ?? inputOTPContext?.slots?.[index];
  if (!slot) return null;

  const { char, hasFakeCaret, isActive } = slot;

  return (
    <div
      data-slot="input-otp-slot"
      data-active={isActive}
      className={`relative flex h-12 w-10 sm:w-11 items-center justify-center border bg-[#F5F2EA] font-mono text-lg font-semibold text-[#22221F] transition-all select-none ${
        invalid
          ? 'border-[#8B2E2E] bg-[#8B2E2E]/5'
          : isActive
            ? 'border-[#B86B49] ring-2 ring-[#B86B49]/25 z-10'
            : 'border-[#22221F]/25'
      }`}
    >
      {char ?? <span className="text-[#45443F]/25 text-xs">•</span>}
      {hasFakeCaret && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="animate-caret-blink h-5 w-[1.5px] bg-[#B86B49]" />
        </div>
      )}
    </div>
  );
}
