import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 24, children, ...props }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export function IconBrand({ size = 32, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true" {...props}>
      <rect x="8" y="5" width="20" height="26" rx="3.5" fill="currentColor" />
      <path d="M4 10V7a3 3 0 0 1 3-3h3M26 4h3a3 3 0 0 1 3 3v3M32 26v3a3 3 0 0 1-3 3h-3M10 32H7a3 3 0 0 1-3-3v-3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <rect x="12.5" y="10" width="11" height="16" rx="1.6" fill="var(--paper, #f3efe5)" />
      <path d="M15.5 22h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function IconUpload(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 16V4" />
      <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
      <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" />
    </Icon>
  );
}

export function IconPlus(props: IconProps) {
  return <Icon {...props}><path d="M12 5v14M5 12h14" /></Icon>;
}

export function IconMinus(props: IconProps) {
  return <Icon {...props}><path d="M5 12h14" /></Icon>;
}

export function IconX(props: IconProps) {
  return <Icon {...props}><path d="m6 6 12 12M18 6 6 18" /></Icon>;
}

export function IconCheck(props: IconProps) {
  return <Icon {...props}><path d="m5 12.5 4.5 4.5L19 7.5" /></Icon>;
}

export function IconAlert(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10.3 3.8 2.4 17.2A1.9 1.9 0 0 0 4 20h16a1.9 1.9 0 0 0 1.6-2.8L13.7 3.8a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4.5M12 17h.01" />
    </Icon>
  );
}

export function IconArrowRight(props: IconProps) {
  return <Icon {...props}><path d="M4 12h16M14 6l6 6-6 6" /></Icon>;
}

export function IconArrowLeft(props: IconProps) {
  return <Icon {...props}><path d="M20 12H4M10 6l-6 6 6 6" /></Icon>;
}

export function IconShield(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3 4.5 6v5.3c0 4.6 3.1 8 7.5 9.7 4.4-1.7 7.5-5.1 7.5-9.7V6L12 3Z" />
      <path d="m8.6 12 2.3 2.3 4.6-4.8" />
    </Icon>
  );
}

export function IconDownload(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 4v11" />
      <path d="m7.5 11 4.5 4.5 4.5-4.5" />
      <path d="M5 20h14" />
    </Icon>
  );
}

export function IconDoc(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 3h8l4 4v14H6a1.5 1.5 0 0 1-1.5-1.5V4.5A1.5 1.5 0 0 1 6 3Z" />
      <path d="M14 3v5h5M8 12h7M8 16h5" />
    </Icon>
  );
}

export function IconRefresh(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M20 7v5h-5" />
      <path d="M19.2 12A7.4 7.4 0 1 0 17 17.3" />
    </Icon>
  );
}

export function IconSpark(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3.5 13.8 9l5.5 1.8-5.5 1.8L12 18l-1.8-5.4-5.5-1.8L10.2 9 12 3.5Z" />
      <path d="M19 16.5v3M17.5 18h3" />
    </Icon>
  );
}
