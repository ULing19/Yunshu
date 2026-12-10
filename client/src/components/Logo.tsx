// The transparent brand mark, sized to fit the UI without the launcher tile.
export function Logo({ size = 28 }: { size?: number }) {
  return <img src="/brand-mark.png" alt="" width={size} height={size} draggable={false} />;
}
