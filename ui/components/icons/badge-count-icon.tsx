import React from 'react';

export function BadgeCountIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {/* Pill with a numeral inside, representing a count instead of text */}
      <rect x="1" y="5.5" width="14" height="5" rx="2.5" ry="2.5" />
      <text
        x="8"
        y="10.2"
        textAnchor="middle"
        fontSize="4.2"
        fontWeight="700"
        fill="currentColor"
        stroke="none"
      >
        #
      </text>
    </svg>
  );
}
