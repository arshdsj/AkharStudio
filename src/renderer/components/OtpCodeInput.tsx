import React, { useRef, useEffect } from 'react';

export interface OtpCodeInputProps {
  idPrefix: string;
  labelId?: string;
  value: string;
  onChange: (nextCode: string) => void;
  onComplete?: (fullCode: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  autoFocusFirst?: boolean;
}

const DIGIT_COUNT = 6;

export const OtpCodeInput: React.FC<OtpCodeInputProps> = ({
  idPrefix,
  labelId,
  value,
  onChange,
  onComplete,
  disabled = false,
  invalid = false,
  describedBy,
  autoFocusFirst = true,
}) => {
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lastCompletedRef = useRef<string>('');

  const digits = Array.from({ length: DIGIT_COUNT }, (_, idx) => value[idx] ?? '');

  useEffect(() => {
    if (value.length < DIGIT_COUNT) {
      lastCompletedRef.current = '';
    }
  }, [value]);

  const emitChange = (nextChars: string[]) => {
    const joined = nextChars.join('').replace(/\D/g, '').slice(0, DIGIT_COUNT);
    onChange(joined);
    if (joined.length === DIGIT_COUNT && joined !== lastCompletedRef.current && !disabled) {
      lastCompletedRef.current = joined;
      onComplete?.(joined);
    }
  };

  const focusIndex = (idx: number) => {
    const clamped = Math.max(0, Math.min(DIGIT_COUNT - 1, idx));
    inputRefs.current[clamped]?.focus();
    inputRefs.current[clamped]?.select();
  };

  const handleDigitChange = (idx: number, raw: string) => {
    if (disabled) return;
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const next = [...digits];
      next[idx] = '';
      emitChange(next);
      return;
    }

    // Handle multi-digit paste/autofill into a single cell
    if (cleaned.length > 1) {
      const pasted = cleaned.slice(0, DIGIT_COUNT).split('');
      const next = Array.from({ length: DIGIT_COUNT }, (_, i) => pasted[i] ?? '');
      emitChange(next);
      focusIndex(Math.min(cleaned.length - 1, DIGIT_COUNT - 1));
      return;
    }

    const next = [...digits];
    next[idx] = cleaned;
    emitChange(next);
    if (idx < DIGIT_COUNT - 1) {
      focusIndex(idx + 1);
    }
  };

  const handleKeyDown = (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === 'Backspace') {
      if (digits[idx]) {
        const next = [...digits];
        next[idx] = '';
        emitChange(next);
        e.preventDefault();
      } else if (idx > 0) {
        const next = [...digits];
        next[idx - 1] = '';
        emitChange(next);
        focusIndex(idx - 1);
        e.preventDefault();
      }
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (idx > 0) focusIndex(idx - 1);
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (idx < DIGIT_COUNT - 1) focusIndex(idx + 1);
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      focusIndex(0);
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      focusIndex(DIGIT_COUNT - 1);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    const text = e.clipboardData?.getData('text') ?? '';
    const cleaned = text.replace(/\D/g, '').slice(0, DIGIT_COUNT);
    if (!cleaned) return;
    e.preventDefault();
    const next = Array.from({ length: DIGIT_COUNT }, (_, i) => cleaned[i] ?? '');
    emitChange(next);
    focusIndex(Math.min(cleaned.length - 1, DIGIT_COUNT - 1));
  };

  return (
    <div
      className="au-otp-grid"
      role="group"
      aria-labelledby={labelId}
      aria-label={labelId ? undefined : '6-digit verification code'}
    >
      {digits.map((digit, idx) => (
        <input
          key={idx}
          ref={(el) => {
            inputRefs.current[idx] = el;
          }}
          id={idx === 0 ? idPrefix : `${idPrefix}-${idx}`}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={idx === 0 ? DIGIT_COUNT : 1}
          autoComplete={idx === 0 ? 'one-time-code' : 'off'}
          spellCheck={false}
          disabled={disabled}
          value={digit}
          aria-label={`Digit ${idx + 1} of ${DIGIT_COUNT}`}
          aria-invalid={invalid ? 'true' : undefined}
          aria-describedby={describedBy}
          data-autofocus={autoFocusFirst && idx === 0 ? true : undefined}
          className="ds-input ds-input--lg au-otp-cell"
          onChange={(e) => handleDigitChange(idx, e.target.value)}
          onKeyDown={(e) => handleKeyDown(idx, e)}
          onPaste={handlePaste}
          onFocus={(e) => e.currentTarget.select()}
        />
      ))}
    </div>
  );
};
