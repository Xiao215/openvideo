import { useId } from "react";

interface OpenVideoLogoProps {
  size?: number;
  className?: string;
}

/**
 * OpenVideo brand emblem ("Open Aperture Prism"):
 * - Open 275° optical lens ring ("O" / open-source aperture)
 * - Swept concave play/cut prism blade ("V" / video / kinetic motion)
 * - Focal 4-point optical glint nested in the negative-space crescent (AI Director)
 */
export function OpenVideoLogo({ size = 18, className }: OpenVideoLogoProps) {
  const uid = useId().replace(/:/g, "");
  const ringGradId = `ov-ring-${uid}`;
  const prismGradId = `ov-prism-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={ringGradId} x1="4" y1="4" x2="27" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f8fafc" />
          <stop offset="52%" stopColor="#86a5ff" />
          <stop offset="100%" stopColor="#5eead4" />
        </linearGradient>
        <linearGradient id={prismGradId} x1="13" y1="10" x2="26" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="65%" stopColor="#a8beff" />
          <stop offset="100%" stopColor="#5eead4" />
        </linearGradient>
      </defs>

      {/* Open 275° optical aperture ring ("O") */}
      <path
        d="M24.2 8.2A11.3 11.3 0 1 0 24.2 23.8"
        stroke={`url(#${ringGradId})`}
        strokeWidth="3.1"
        strokeLinecap="round"
      />

      {/* Swept kinetic shutter-blade play prism ("V" / Play) */}
      <path
        d="M14.2 10.3L25.6 16L14.2 21.7C16.3 18.6 16.3 13.4 14.2 10.3Z"
        fill={`url(#${prismGradId})`}
      />

      {/* Focal 4-point optical glint inside negative-space crescent */}
      <path
        d="M10.4 13.1C10.4 14.9 9.5 16 7.7 16C9.5 16 10.4 17.1 10.4 18.9C10.4 17.1 11.3 16 13.1 16C11.3 16 10.4 14.9 10.4 13.1Z"
        fill="#f8fafc"
        fillOpacity="0.92"
      />
    </svg>
  );
}
