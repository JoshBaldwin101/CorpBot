const LINE =
  "M0 88 L26 104 L48 96 L70 122 L94 114 L116 138 L140 128 L162 154 L186 146 L208 170 L232 162 L250 184 L274 176 L298 198 L322 188 L344 168 L368 180 L392 170 L416 194 L440 184 L462 208 L486 198 L510 222 L534 214 L558 238 L582 228 L606 252 L630 244 L654 270 L678 260 L700 286 L722 278 L742 312 L758 300 L776 348 L794 392 L812 378 L832 428 L854 462 L876 448 L900 492 L926 524 L952 512 L1000 552";

const AREA = `${LINE} L1000 600 L0 600 Z`;

export function ErrorBackdrop() {
  return (
    <div className="error-backdrop" aria-hidden="true">
      <svg className="error-graph" viewBox="0 0 1000 600" preserveAspectRatio="none">
        <defs>
          <linearGradient id="error-graph-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ff8665" stopOpacity="0.34" />
            <stop offset="48%" stopColor="#ff8665" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#ff8665" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={AREA} fill="url(#error-graph-fill)" />
        <path d={LINE} fill="none" stroke="#ff8665" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
