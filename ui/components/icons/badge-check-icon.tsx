import React from 'react';

export function BadgeCheckIcon({ className = 'h-5 w-5' }: { className?: string }) {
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
      {/* Pill with a tick inside, representing a set/unset indicator */}
      <rect x="1" y="5.5" width="14" height="5" rx="2.5" ry="2.5" />
      <polyline points="5,8.2 7,10 11,6.2" strokeWidth="1.4" />
    </svg>
  );
}
