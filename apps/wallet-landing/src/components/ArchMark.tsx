const ARCH_MARK_PATH =
  "M92.3 392.3H5.5C1.2 392.3-1.4 387.6.8 384L226.9 24.7C236.7 9.3 253.5 0 272 0s35.3 9.2 45 24.7L543.1 384c2.3 3.6-.3 8.3-4.7 8.3H451.2c-1.9 0-3.7-1-4.7-2.6L306.3 166.2c-3.7-5.9-8.8-10.6-14.7-13.9-5.9-3.3-12.6-5-19.7-5-14.1 0-26.9 7-34.4 18.9L97 389.8c-1 1.6-2.8 2.5-4.7 2.5Z";

interface ArchMarkProps {
  size?: number;
  framed?: boolean;
  color?: string;
  label?: string;
}

export function ArchMark({
  size = 28,
  framed = true,
  color = "#FF5E00",
  label,
}: ArchMarkProps) {
  if (framed) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 128 128"
        fill="none"
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      >
        <rect width="128" height="128" rx="28" fill="#16161A" stroke="#2A2A30" strokeWidth="3" />
        <g transform="translate(20 32.2) scale(0.1618)">
          <path d={ARCH_MARK_PATH} fill={color} />
        </g>
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={Math.round((size * 393) / 544)}
      viewBox="0 0 544 393"
      fill="none"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <path d={ARCH_MARK_PATH} fill={color} />
    </svg>
  );
}
