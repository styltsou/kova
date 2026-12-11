/** The Film glyph on its display pixel grid, so its thin rails do not scale from 24 to 32 px. */
export function VideoPlaceholderIcon({ size, testId }: { size: 16 | 32; testId?: string }) {
  const large = size === 32;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={large ? 2 : 1}
      strokeLinejoin="round"
      className="shrink-0"
      aria-hidden="true"
      data-testid={testId}
    >
      <rect
        x={large ? 4 : 1.5}
        y={large ? 4 : 1.5}
        width={large ? 24 : 13}
        height={large ? 24 : 13}
        rx={large ? 3 : 1.5}
      />
      <path
        shapeRendering="crispEdges"
        d={
          large
            ? "M10 4v24M22 4v24M4 10h6M22 10h6M4 16h24M4 22h6M22 22h6"
            : "M4.5 1.5v13M11.5 1.5v13M1.5 5.5h3M11.5 5.5h3M1.5 8.5h13M1.5 11.5h3M11.5 11.5h3"
        }
      />
    </svg>
  );
}
