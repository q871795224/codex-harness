// A small isometric notebook drawn in the app palette.
export function Diagram() {
  return (
    <svg className="study-diagram" viewBox="0 0 280 208" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="lh-cover" x1="0" x2=".9" y1="0" y2="1">
          <stop stopColor="#a8bcff" />
          <stop offset="1" stopColor="#607adf" />
        </linearGradient>
        <linearGradient id="lh-paper">
          <stop stopColor="#b7c6f2" />
          <stop offset=".58" stopColor="#f3f6ff" />
          <stop offset="1" stopColor="#d8e0ff" />
        </linearGradient>
        <pattern id="lh-grid" width="24" height="14" patternUnits="userSpaceOnUse">
          <path d="M0 7 12 0 24 7 12 14Z" stroke="currentColor" strokeWidth=".6" />
        </pattern>
      </defs>
      <path fill="url(#lh-grid)" opacity=".24" d="M4 104 146 18 277 94 139 184Z" />
      <g transform="translate(0 5)" strokeLinejoin="round">
        <path d="M41 123 161 57 238 100 118 170Z" fill="#293c89" opacity=".25" />
        <path d="M48 104 168 37 238 82 238 107 121 174 48 131Z" fill="#425ab8" />
        <path d="M49 101 121 143 234 79 234 103 121 168 49 126Z" fill="url(#lh-paper)" />
        {[0, 1, 2].map((i) => (
          <path key={i} d={`M121 ${149 + i * 6}l112 -64`} stroke="#7187ce" opacity=".45" />
        ))}
        <path d="M48 99 165 32Q169 30 174 33L238 71Q242 74 238 78L122 145 48 103Z" fill="#405ab0" />
        <path d="M48 99 165 31Q169 29 174 32L238 71Q241 73 237 75L122 142Z" fill="url(#lh-cover)" stroke="#b6caff" />
        <path d="M48 99 122 142 122 172 48 130Q41 124 42 112Q42 103 48 99Z" fill="#5873d5" />
        <path d="M56 98 127 139" stroke="#cdd7ff" opacity=".55" />
        <path d="M146 149 160 141 160 180 153 177 146 187Z" fill="#f4b471" />
        <g transform="matrix(.9 .52 -.9 .52 165 46)" stroke="#fff" strokeWidth="2.4" strokeLinecap="round">
          <path d="M0 6h46 M0 15h32 M0 24h39" />
          <path d="M11 68 28 52 47 62 55 46M11 68l19 14 17-20" strokeWidth="1.3" />
          {[
            [11, 68],
            [28, 52],
            [47, 62],
            [55, 46],
            [30, 82],
          ].map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r="3.2" fill="white" />
          ))}
        </g>
        <path d="M65 40v21M55 50h20M222 137v14M215 144h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </g>
    </svg>
  )
}
