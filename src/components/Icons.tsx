import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

/**
 * Custom thick, rounded, duotone-accent SVG icons designed specifically for Sweek.
 * Consistent 2.3px rounded strokes + subtle interior fills for a chunky, tactile feel.
 */

export function HomeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4.5 10.6 11.1 5a1.5 1.5 0 0 1 1.8 0l6.6 5.6a1.5 1.5 0 0 1 .5 1.15V18a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 18v-6.25a1.5 1.5 0 0 1 .5-1.15Z" fill="currentColor" fillOpacity="0.16" />
      <path d="M9.5 20.5v-5a2.5 2.5 0 0 1 5 0v5" />
    </svg>
  );
}

export function ProxyIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.15" />
      <ellipse cx="12" cy="12" rx="3.8" ry="8.5" />
      <path d="M4.2 9.5h15.6M4.2 14.5h15.6" />
    </svg>
  );
}

export function RequestsIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="4" fill="currentColor" fillOpacity="0.14" />
      <path d="M7 12h2.6l1.7-3.6 2.6 7.2 1.7-3.6H17" />
    </svg>
  );
}

export function SettingsIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M12 4v2M12 18v2M4 12h2M18 12h2M6.34 6.34l1.42 1.42M16.24 16.24l1.42 1.42M17.66 6.34l-1.42 1.42M7.76 16.24l-1.42 1.42" />
      <circle cx="12" cy="12" r="4.5" fill="currentColor" fillOpacity="0.2" />
    </svg>
  );
}

export function PanelLeftOpenIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" fill="currentColor" fillOpacity="0.12" />
      <path d="M9.5 4.5v15" />
      <path d="m13.5 9.5 2.5 2.5-2.5 2.5" />
    </svg>
  );
}

export function PanelLeftCloseIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" fill="currentColor" fillOpacity="0.12" />
      <path d="M9.5 4.5v15" />
      <path d="m16 9.5-2.5 2.5 2.5 2.5" />
    </svg>
  );
}

export function PowerIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M12 3.5v7.5" />
      <path d="M6.8 6.8a7.8 7.8 0 1 0 10.4 0" />
    </svg>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M12 3.5 5 6.3v5.4c0 4.5 3 8 7 9.3 4-1.3 7-4.8 7-9.3V6.3L12 3.5Z" fill="currentColor" fillOpacity="0.18" />
      <path d="m9.2 12.2 2 2 3.8-4" />
    </svg>
  );
}

export function RouteIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="6.5" cy="17.5" r="2.5" fill="currentColor" fillOpacity="0.22" />
      <circle cx="17.5" cy="6.5" r="2.5" fill="currentColor" fillOpacity="0.22" />
      <path d="M9 17.5h4.5a3 3 0 0 0 0-6h-3a3 3 0 0 1 0-6H15" />
    </svg>
  );
}

export function BoltIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M13.2 3.5 5.8 13h5.4l-.8 7.5L18.2 11h-5.4l.4-7.5Z" />
    </svg>
  );
}

export function ArrowDownCircleIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.18" />
      <path d="M12 8.2v7.6M8.8 12.8 12 16l3.2-3.2" />
    </svg>
  );
}

export function ArrowUpCircleIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.18" />
      <path d="M12 15.8V8.2M8.8 11.2 12 8l3.2 3.2" />
    </svg>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" {...props}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function BanIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.16" />
      <path d="m6.5 6.5 11 11" />
    </svg>
  );
}

export function LogsIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="4.5" y="3.5" width="15" height="17" rx="3.5" fill="currentColor" fillOpacity="0.16" />
      <path d="M8.5 9h7M8.5 13h7M8.5 17h4.5" />
    </svg>
  );
}

export function RadarIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.14" />
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 12 16.5 7.5" />
    </svg>
  );
}

export function EditIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L9 18l-4 1 1-4 10.5-10.5Z" fill="currentColor" fillOpacity="0.18" />
    </svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4.5 7h15M9.5 4h5M7 7l.8 11.2A2.2 2.2 0 0 0 10 20.2h4a2.2 2.2 0 0 0 2.2-2L17 7" fill="currentColor" fillOpacity="0.15" />
    </svg>
  );
}

export function MoreIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
      <circle cx="6.5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="17.5" cy="12" r="1.8" />
    </svg>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m7 10 5 5 5-5" />
    </svg>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m10 7 5 5-5 5" />
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m5.5 12.5 4.2 4.2L18.5 8" />
    </svg>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" {...props}>
      <path d="m7 7 10 10M17 7 7 17" />
    </svg>
  );
}

export function MinimizeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" {...props}>
      <path d="M6 12h12" />
    </svg>
  );
}

export function MaximizeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="6" y="6" width="12" height="12" rx="3" />
    </svg>
  );
}

export function RestoreIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="5.5" y="8.5" width="10" height="10" rx="2.5" />
      <path d="M9 8.5V7a2 2 0 0 1 2-2h5.5a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2H15.5" />
    </svg>
  );
}

export function ClipboardIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="6" y="5" width="12" height="15" rx="3" fill="currentColor" fillOpacity="0.16" />
      <rect x="9" y="3.5" width="6" height="3" rx="1.5" />
    </svg>
  );
}

export function EyeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z" fill="currentColor" fillOpacity="0.14" />
      <circle cx="12" cy="12" r="2.5" />
    </svg>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4 4l16 16" />
      <path d="M10.5 6.2A9.4 9.4 0 0 1 12 6c5.5 0 9 6 9 6a16 16 0 0 1-3.2 3.8M6.5 8.5A15.8 15.8 0 0 0 3 12s3.5 6 9 6a9.3 9.3 0 0 0 3.2-.6" />
    </svg>
  );
}

export function SpinnerIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" {...props}>
      <path d="M12 3.5a8.5 8.5 0 1 1-6.5 3" />
    </svg>
  );
}

export function CompactViewIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" strokeOpacity="0.55" />
      <rect x="12.5" y="7.5" width="5" height="9" rx="1.5" fill="currentColor" fillOpacity="0.18" />
      <path d="M6.5 12h3.5m0 0-1.6-1.6M10 12l-1.6 1.6" />
    </svg>
  );
}

export function ExpandViewIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" />
      <path d="M9.5 4.5v15" strokeOpacity="0.6" />
      <path d="M12.5 12h4.5m0 0-1.8-1.8M17 12l-1.8 1.8" />
    </svg>
  );
}
