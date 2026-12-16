/** Watched part of a title, drawn along the bottom edge of its picture (the parent is positioned). */
export function ProgressLine({ percent }: { percent?: number }) {
  if (percent === undefined) return null;
  return (
    <span
      className="progress-line"
      role="progressbar"
      aria-label="Fortschritt"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <span style={{ width: `${percent}%` }} />
    </span>
  );
}
