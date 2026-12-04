/** Brand mark: three picks joining into one bet. */
export function Mark() {
  return (
    <svg className="mark" width="30" height="30" viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id="mk" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a58bff" />
          <stop offset="1" stopColor="#6a2cf5" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#mk)" />
      <path d="M8 9.5h6.5M8 16h9M8 22.5h6.5" stroke="#fff" strokeOpacity=".55" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M14.5 9.5 21 16l-6.5 6.5M17 16h4" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="23.5" cy="16" r="2.6" fill="#fff" />
    </svg>
  );
}
