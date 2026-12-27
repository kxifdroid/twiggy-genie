export function Brand() {
  return (
    <div className="brand">
      <svg viewBox="0 0 48 48" width="42" fill="none" aria-hidden="true">
        <rect width="48" height="48" rx="15" fill="#f15b2b" />
        <g transform="rotate(-9 24 27)" fill="white">
          <path d="M7 30h34q-1 5-8 5H15q-6 0-8-5Zm3-2a14 14 0 0 1 28 0Z" />
          <circle cx="24" cy="13" r="2.6" />
          <path d="M15 24q1-4 6-6" stroke="#f15b2b" strokeWidth="2" strokeLinecap="round" />
        </g>
        <path fill="white" d="m35 5 1.4 5L41 12l-4.6 1.4L35 18l-1.6-4.6L29 12l4.4-2Z" />
      </svg>
      <span>
        Twiggy <i>Genie</i>
      </span>
    </div>
  );
}

export function Genie() {
  return (
    <svg className="genie" viewBox="0 0 236 156" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="body" x2="0.35" y2="1">
          <stop stopColor="#ffb04d" />
          <stop offset=".65" stopColor="#ff7438" />
          <stop offset="1" stopColor="#ff5526" />
        </linearGradient>
        <linearGradient id="toque" x2="0" y2="1">
          <stop stopColor="white" />
          <stop offset="1" stopColor="#fff0d9" />
        </linearGradient>
      </defs>
      <ellipse cx="118" cy="146" rx="44" ry="5" fill="#ffead9" />
      <g strokeLinecap="round" strokeLinejoin="round">
        <path
          d="M46 60q4 16 16 17-14 3-16 17-2-14-14-17 12-2 14-17M190 16q2 14 14 17-12 3-14 16-3-13-15-16 12-3 15-17"
          fill="#ffc64a"
          stroke="#ec9721"
          strokeWidth="2"
        />
        <path d="M65 26v12m-6-6h12m121 74v12m-6-6h12" stroke="#ff7234" strokeWidth="3.5" />
        <circle cx="31" cy="106" r="3.5" fill="#ffb237" />
        <circle cx="175" cy="63" r="3" fill="#ffc64a" />
        <g transform="rotate(-7 115 77)" strokeWidth="3.3" stroke="#643020">
          <path
            d="M75 81c0-26 16-42 42-42 30 0 45 23 44 47-1 24-19 48-55 49-23 1-38-10-40-21-1-6 3-8 8-5 7 4 11 4 15 2-9-8-14-16-14-30Z"
            fill="url(#body)"
          />
          <path d="M78 119q18 13 40 6" stroke="#ffb262" strokeWidth="4" />
          <path d="M80 96C70 87 58 94 61 104c3 11 16 13 24 7" fill="#ff8b39" />
          <path d="M154 94c10-12 17-17 22-12 8 7-4 27-20 29" fill="#ff8b39" />
          <path
            d="M84 62 82 46c-22-8-12-44 13-34 10-15 36-10 41 6 25-6 33 28 10 35l-2 12Q115 53 84 62Z"
            fill="url(#toque)"
          />
          <path d="M84 53q26-8 60 3" stroke="#f0caa1" strokeWidth="3" />
          <path d="m97 47-3-9m18 7-1-11m17 13 3-9" stroke="#643020" strokeWidth="2.6" />
          <path d="M79 32q-1-11 10-12m12-3q7-8 17-5" stroke="white" strokeWidth="5" />
          <g stroke="none">
            <ellipse cx="101" cy="81" rx="4.6" ry="7.5" fill="#432416" />
            <ellipse cx="136" cy="81" rx="4.6" ry="7.5" fill="#432416" />
            <circle cx="102" cy="78" r="1.6" fill="white" />
            <circle cx="137" cy="78" r="1.6" fill="white" />
            <ellipse cx="92" cy="91" rx="7" ry="4" fill="#ff513d" />
            <ellipse cx="145" cy="91" rx="7" ry="4" fill="#ff513d" />
          </g>
          <path d="M109 91q9 4 19 0c-1 16-17 16-19 0Z" fill="#542319" strokeWidth="2.6" />
          <path d="M113 98q5-4 11 0-6 7-11 0" stroke="none" fill="#ff9385" />
        </g>
        <path d="M194 62q14-9 17-2m-10 12 12 1M58 123l-10 7" stroke="#ffae6c" strokeWidth="3" />
      </g>
    </svg>
  );
}

export function EmptyBag() {
  return (
    <svg width="132" viewBox="0 0 150 112" fill="none" aria-hidden="true">
      <ellipse cx="76" cy="100" rx="49" ry="5" fill="#f6e7d9" />
      <g stroke="#b4815d" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round">
        <path d="m46 37 60-5 9 58-16 9-60-5Z" fill="#ffdfb4" />
        <path d="m97 38 9-6 9 58-16 9Z" fill="#f1bc85" />
        <path d="m46 37 51 1 9-6-53-1Z" fill="#ffeace" />
        <path d="M60 32c0-26 26-26 26 0M56 49c0-31 28-31 28 0" strokeWidth="3" />
        <path d="M60 66v4m19-3v4m-14 3q4 6 9 0" stroke="#70442c" strokeWidth="3" />
        <path d="m27 41-6-5m13-7-3-7m86 35h12m-6-6v12" stroke="#efa14d" strokeWidth="3" />
        <path d="M119 14q0 8 8 10-8 1-8 9-2-8-9-9 7-2 9-10Z" fill="#ffca75" stroke="#efad5c" />
        <path d="m53 73 4 1m26 0 4 1" stroke="#f6a379" strokeWidth="4" />
      </g>
    </svg>
  );
}
