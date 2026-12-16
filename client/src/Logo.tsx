// לוגו RT – האותיות בנויות מקווי מעגל (בסגנון כונן מחשבים)
const O = '#F26A21';
const G = '#4A4A4A';

export function Logo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="24 8 134 98" role="img" aria-label="RT" xmlns="http://www.w3.org/2000/svg">
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M31.3 21.1 A26 26 0 1 1 31.3 60.9" stroke={O} strokeWidth="3" />
        <path d="M37.1 28 A17 17 0 1 1 37.1 54" stroke={G} strokeWidth="1.8" />
        <path d="M42.9 34.9 A8 8 0 1 1 42.9 47.1" stroke={O} strokeWidth="1.4" strokeDasharray="1 4" />
        <path d="M31.3 60.9 V98" stroke={O} strokeWidth="3" />
        <path d="M48 67 L72 98" stroke={O} strokeWidth="3" />
        <path d="M86 15 H150" stroke={O} strokeWidth="3" />
        <path d="M94 24 H142" stroke={G} strokeWidth="1.8" />
        <path d="M102 33 H134" stroke={O} strokeWidth="1.4" strokeDasharray="1 4" />
        <path d="M118 15 V98" stroke={O} strokeWidth="3" />
      </g>
      <g fill={G}>
        <circle cx="31.3" cy="21.1" r="4.5" /><circle cx="31.3" cy="60.9" r="4.5" />
        <circle cx="94" cy="24" r="3" /><circle cx="142" cy="24" r="3" />
      </g>
      <g fill={O}>
        <circle cx="37.1" cy="28" r="3.2" /><circle cx="37.1" cy="54" r="3.2" />
        <circle cx="31.3" cy="98" r="4" /><circle cx="72" cy="98" r="4" /><circle cx="118" cy="98" r="4" />
        <circle cx="86" cy="15" r="4" /><circle cx="150" cy="15" r="4" />
      </g>
    </svg>
  );
}
