import { AsIcon } from "./AsIcon";

// Lucide icon paths bổ sung cho Feed đối thủ (nét 2, currentColor); tên khác rơi về AsIcon.
const P: Record<string, string> = {
  facebook: "<path d=\"M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z\"/>",
  instagram: "<rect width=\"20\" height=\"20\" x=\"2\" y=\"2\" rx=\"5\" ry=\"5\"/><path d=\"M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z\"/><path d=\"M17.5 6.5h.01\"/>",
  messenger: "<path d=\"M7.9 20A9 9 0 1 0 4 16.1L2 22z\"/>",
  globe: "<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M2 12h20\"/><path d=\"M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z\"/>",
  threads: "<circle cx=\"12\" cy=\"12\" r=\"4\"/><path d=\"M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8\"/>",
  ext: "<path d=\"M15 3h6v6\"/><path d=\"M10 14L21 3\"/><path d=\"M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6\"/>",
  trash: "<path d=\"M3 6h18\"/><path d=\"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6\"/><path d=\"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2\"/>",
  plus: "<path d=\"M5 12h14M12 5v14\"/>",
  target: "<circle cx=\"12\" cy=\"12\" r=\"10\"/><circle cx=\"12\" cy=\"12\" r=\"6\"/><circle cx=\"12\" cy=\"12\" r=\"2\"/>",
  chevdown: "<path d=\"M6 9l6 6 6-6\"/>",
  loader: "<path d=\"M21 12a9 9 0 1 1-6.2-8.6\"/>",
  userplus: "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\"/><circle cx=\"9\" cy=\"7\" r=\"4\"/><path d=\"M19 8v6M22 11h-6\"/>",
  arrowsort: "<path d=\"M11 5h10M11 9h7M11 13h4M3 17l3 3 3-3M6 18V4\"/>",
};

export function AfIcon({ n, size }: { n: string; size?: number }) {
  if (!P[n]) return <AsIcon n={n} size={size} />;
  return (
    <svg className="as-i" aria-hidden="true" viewBox="0 0 24 24" style={size ? { width: size, height: size } : undefined} dangerouslySetInnerHTML={{ __html: P[n] }} />
  );
}

export const PLATFORM: Record<string, [string, string]> = {
  facebook: ["facebook", "Facebook"], instagram: ["instagram", "Instagram"], messenger: ["messenger", "Messenger"],
  audience_network: ["globe", "Audience Network"], threads: ["threads", "Threads"],
};
