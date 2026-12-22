type IconProps = {
  size?: number;
  className?: string;
  strokeWidth?: number;
};

function baseProps({ size = 20, className, strokeWidth = 1.8 }: IconProps) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className,
    "aria-hidden": true,
  };
}

export function LogoMark({ size = 22, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 313 397"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M140 0H42.5A42.5 42.5 0 0 0 0 42.5V354.5A42.5 42.5 0 0 0 42.5 397H140L112 349H66A16 16 0 0 1 50 333V64A16 16 0 0 1 66 48H112Z"
        fill="currentColor"
      />
      <path
        d="M173 0H270.5A42.5 42.5 0 0 1 313 42.5V354.5A42.5 42.5 0 0 1 270.5 397H173L201 349H247A16 16 0 0 0 263 333V64A16 16 0 0 0 247 48H201Z"
        fill="currentColor"
        opacity=".85"
      />
      <path d="M112 130.5 227.5 198.5 112 266.5Z" fill="currentColor" />
    </svg>
  );
}

export function IconUpload(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M12 16V4" />
      <path d="m8 8 4-4 4 4" />
      <path d="M4 15.5v2.8A1.7 1.7 0 0 0 5.7 20h12.6a1.7 1.7 0 0 0 1.7-1.7v-2.8" />
    </svg>
  );
}

export function IconVideo(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m10 9.2 4.8 2.8L10 14.8V9.2Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="m5 12.7 4.2 4.1L19 7.2" />
    </svg>
  );
}

export function IconCheckCircle(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.3 2.7 2.7L16.4 9" />
    </svg>
  );
}

export function IconFolder(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8A1.5 1.5 0 0 1 19 18.5H5A1.5 1.5 0 0 1 3.5 17V7Z" />
    </svg>
  );
}

export function IconSettings(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 7h8.5M16.5 7H20M4 12h3.5M11.5 12H20M4 17h8.5M16.5 17H20" />
      <circle cx="14.5" cy="7" r="2" />
      <circle cx="9.5" cy="12" r="2" />
      <circle cx="14.5" cy="17" r="2" />
    </svg>
  );
}

export function IconX(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

export function IconWarning(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M12 4.2 2.9 19.6h18.2L12 4.2Z" />
      <path d="M12 9.2v4.6" />
      <circle cx="12" cy="16.9" r=".8" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconSpark(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M12 3.4 13.8 9l5.6 1.9-5.6 1.9L12 18.4l-1.8-5.6L4.6 10.9 10.2 9 12 3.4Z" />
    </svg>
  );
}

export function IconArrowRight(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 12h16" />
      <path d="m14 6 6 6-6 6" />
    </svg>
  );
}

export function IconLoader(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  );
}

export function IconLock(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8.2 10V7.4a3.8 3.8 0 0 1 7.6 0V10" />
    </svg>
  );
}

export function IconUnlock(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8.2 10V7.4a3.8 3.8 0 0 1 7.6 0" />
    </svg>
  );
}

export function IconMonitor(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="3" y="4.5" width="18" height="12.5" rx="2" />
      <path d="M9 21h6M12 17v4" />
    </svg>
  );
}

export function IconImage(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m4 17 5.2-5.2a1.6 1.6 0 0 1 2.2 0L16 16.4l1.4-1.4a1.6 1.6 0 0 1 2.2 0L21 16.5" />
    </svg>
  );
}

export function IconFilm(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M7 5v14M17 5v14M3 9.5h4M17 9.5h4M3 14.5h4M17 14.5h4" />
    </svg>
  );
}

export function IconChevronDown(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function IconPlay(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M8 5v14l11-7L8 5Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconSkipBack(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M6 5v14" strokeWidth={2.2} />
      <path d="M19 5 9 12l10 7V5Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconPause(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M9 5.5v13M15 5.5v13" strokeWidth={2.4} />
    </svg>
  );
}

export function IconTrash(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 7h16" />
      <path d="M9 7V4.8h6V7" />
      <path d="m6.2 7 .9 13h9.8l.9-13" />
      <path d="M10 11v5.5M14 11v5.5" />
    </svg>
  );
}

export function IconEdit(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" />
      <path d="m13.5 6.5 4 4" />
    </svg>
  );
}

export function IconRefresh(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M20 11a8 8 0 1 0-2.4 5.7" />
      <path d="M20 5v6h-6" />
    </svg>
  );
}

export function IconScissors(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <path d="M8.2 7.5 20 19M8.2 16.5 20 5" />
    </svg>
  );
}

export function IconLayers(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="m12 3.8 8.2 4.4-8.2 4.4-8.2-4.4L12 3.8Z" />
      <path d="m4.3 12.3 7.7 4.1 7.7-4.1" />
      <path d="m4.3 16.4 7.7 4.1 7.7-4.1" />
    </svg>
  );
}

export function IconPlus(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconUndo(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M9 7 4 12l5 5" />
      <path d="M4 12h9.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

export function IconRedo(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="m15 7 5 5-5 5" />
      <path d="M20 12h-9.5a5.5 5.5 0 0 0 0 11H13" />
    </svg>
  );
}

export function IconEye(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M2.8 12S6.2 6.2 12 6.2 21.2 12 21.2 12 17.8 17.8 12 17.8 2.8 12 2.8 12Z" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  );
}

export function IconEyeOff(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 4.5 20 20" />
      <path d="M9.5 6.7A9.6 9.6 0 0 1 12 6.2c5.8 0 9.2 5.8 9.2 5.8a16 16 0 0 1-2.7 3.4" />
      <path d="M6 8.2A16.7 16.7 0 0 0 2.8 12S6.2 17.8 12 17.8a10 10 0 0 0 3.2-.5" />
    </svg>
  );
}

export function IconMusic(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M9 18V6.5l10-2v10" />
      <circle cx="6.5" cy="18" r="2.5" />
      <circle cx="16.5" cy="16" r="2.5" />
    </svg>
  );
}

export function IconVolume(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 9.5h3.5L12 6v12L7.5 14.5H4v-5Z" />
      <path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" />
    </svg>
  );
}

export function IconVolumeOff(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 9.5h3.5L12 6v12L7.5 14.5H4v-5Z" />
      <path d="m16 9.5 5 5M21 9.5l-5 5" />
    </svg>
  );
}

export function IconMic(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" />
      <path d="M12 18v3M9 21h6" />
    </svg>
  );
}
