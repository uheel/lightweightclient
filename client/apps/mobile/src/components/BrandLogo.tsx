import { useId } from "react";

export const APP_NAME = "Radar Config";

/** Radar Config 品牌徽标（守护之弧）：深岩蓝渐变底 + 双层 45° 开口同心弧 + 青绿信标原点 */
export function BrandLogo({ size = 44, className }: { size?: number; className?: string }) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="50" y1="0" x2="50" y2="100" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#111B25" />
          <stop offset="50%" stopColor="#172532" />
          <stop offset="100%" stopColor="#1E2E3E" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${gradId})`} />
      <path
        d="M 64.164 26.428 A 27.5 27.5 0 1 0 73.572 35.836"
        stroke="#F5F9FC"
        strokeWidth="5.4"
        strokeLinecap="round"
      />
      <path
        d="M 55.195 35.396 A 15.5 15.5 0 1 0 64.604 44.805"
        stroke="#F5F9FC"
        strokeWidth="5.4"
        strokeLinecap="round"
      />
      <circle cx="50" cy="50" r="5.2" fill="#54DCC8" />
    </svg>
  );
}
