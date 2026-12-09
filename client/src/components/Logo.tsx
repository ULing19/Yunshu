// The same source artwork used for platform application icons.
export function Logo({ size = 28 }: { size?: number }) {
  return <img src="/icon.png" alt="" width={size} height={size} draggable={false} />;
}
