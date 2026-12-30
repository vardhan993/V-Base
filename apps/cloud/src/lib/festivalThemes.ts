// Festival and major-day visual themes selectable by the Super Admin.
// Themes only change visual accents, background glow, and an optional banner.
// They do not change data, permissions, pricing, or business logic.

export interface FestivalTheme {
  id: string;
  name: string;
  emoji: string;
  date: string;
  primary: string;
  accent: string;
  glow: string;
}

export const FESTIVAL_THEMES: FestivalTheme[] = [
  { id: "default", name: "Default (no festival theme)", emoji: "", date: "", primary: "#1d7dfa", accent: "#38bdf8", glow: "56, 189, 248" },
  // India — festivals and national days
  { id: "new-year", name: "New Year", emoji: "🎉", date: "January 1", primary: "#6d4aff", accent: "#fbbf24", glow: "251, 191, 36" },
  { id: "lohri", name: "Lohri", emoji: "🔥", date: "January 13", primary: "#ea580c", accent: "#fbbf24", glow: "251, 146, 60" },
  { id: "pongal", name: "Pongal / Makar Sankranti", emoji: "🌾", date: "January 14–15", primary: "#ca8a04", accent: "#22c55e", glow: "250, 204, 21" },
  { id: "republic-day", name: "Republic Day (India)", emoji: "🇮🇳", date: "January 26", primary: "#f97316", accent: "#22c55e", glow: "249, 115, 22" },
  { id: "basant-panchami", name: "Basant Panchami", emoji: "🌼", date: "Spring", primary: "#eab308", accent: "#fde047", glow: "253, 224, 71" },
  { id: "valentines-day", name: "Valentine's Day", emoji: "❤️", date: "February 14", primary: "#e11d48", accent: "#fb7185", glow: "244, 63, 94" },
  { id: "maha-shivratri", name: "Maha Shivratri", emoji: "🔱", date: "February / March", primary: "#2563eb", accent: "#93c5fd", glow: "147, 197, 253" },
  { id: "holi", name: "Holi", emoji: "🎨", date: "March", primary: "#db2777", accent: "#facc15", glow: "236, 72, 153" },
  { id: "women-day", name: "International Women's Day", emoji: "♀️", date: "March 8", primary: "#a855f7", accent: "#f472b6", glow: "192, 132, 252" },
  { id: "ugadi", name: "Ugadi / Gudi Padwa", emoji: "🌱", date: "March / April", primary: "#15803d", accent: "#facc15", glow: "134, 239, 172" },
  { id: "ram-navami", name: "Ram Navami", emoji: "🏹", date: "March / April", primary: "#f97316", accent: "#fde047", glow: "253, 186, 116" },
  { id: "baisakhi", name: "Baisakhi / Bihu", emoji: "🌾", date: "April 13–15", primary: "#d97706", accent: "#84cc16", glow: "250, 204, 21" },
  { id: "ambedkar-jayanti", name: "Ambedkar Jayanti", emoji: "📘", date: "April 14", primary: "#1d4ed8", accent: "#60a5fa", glow: "96, 165, 250" },
  { id: "tamil-new-year", name: "Tamil New Year / Vishu", emoji: "🌞", date: "April 14", primary: "#dc2626", accent: "#facc15", glow: "248, 113, 113" },
  { id: "mahavir-jayanti", name: "Mahavir Jayanti", emoji: "🕊️", date: "March / April", primary: "#0d9488", accent: "#fde68a", glow: "94, 234, 212" },
  { id: "hanuman-jayanti", name: "Hanuman Jayanti", emoji: "🚩", date: "April", primary: "#ea580c", accent: "#f87171", glow: "251, 146, 60" },
  { id: "akshaya-tritiya", name: "Akshaya Tritiya", emoji: "🪙", date: "April / May", primary: "#b45309", accent: "#fde047", glow: "253, 224, 71" },
  { id: "good-friday", name: "Good Friday", emoji: "✝️", date: "March / April", primary: "#475569", accent: "#a78bfa", glow: "148, 163, 184" },
  { id: "easter", name: "Easter", emoji: "🐣", date: "March / April", primary: "#8b5cf6", accent: "#f9a8d4", glow: "196, 181, 253" },
  { id: "eid-fitr", name: "Eid al-Fitr", emoji: "🌙", date: "Islamic calendar", primary: "#059669", accent: "#fde047", glow: "52, 211, 153" },
  { id: "eid-adha", name: "Eid al-Adha", emoji: "🕌", date: "Islamic calendar", primary: "#047857", accent: "#fbbf24", glow: "52, 211, 153" },
  { id: "buddha-purnima", name: "Buddha Purnima", emoji: "☸️", date: "April / May", primary: "#d97706", accent: "#fde68a", glow: "252, 211, 77" },
  { id: "mothers-day", name: "Mother's Day", emoji: "💐", date: "May", primary: "#e11d48", accent: "#f9a8d4", glow: "251, 113, 133" },
  { id: "fathers-day", name: "Father's Day", emoji: "👔", date: "June", primary: "#0369a1", accent: "#7dd3fc", glow: "56, 189, 248" },
  { id: "yoga-day", name: "International Yoga Day", emoji: "🧘", date: "June 21", primary: "#16a34a", accent: "#a3e635", glow: "134, 239, 172" },
  { id: "raksha-bandhan", name: "Raksha Bandhan", emoji: "🧵", date: "August", primary: "#db2777", accent: "#fbbf24", glow: "244, 114, 182" },
  { id: "janmashtami", name: "Krishna Janmashtami", emoji: "🪈", date: "August", primary: "#1d4ed8", accent: "#facc15", glow: "96, 165, 250" },
  { id: "ganesh-chaturthi", name: "Ganesh Chaturthi", emoji: "🐘", date: "August / September", primary: "#ea580c", accent: "#fde047", glow: "251, 146, 60" },
  { id: "onam", name: "Onam", emoji: "🌸", date: "August / September", primary: "#ca8a04", accent: "#22c55e", glow: "250, 204, 21" },
  { id: "teachers-day", name: "Teachers' Day", emoji: "📚", date: "September 5", primary: "#7c3aed", accent: "#c4b5fd", glow: "196, 181, 253" },
  { id: "gandhi-jayanti", name: "Gandhi Jayanti", emoji: "🕊️", date: "October 2", primary: "#475569", accent: "#e2e8f0", glow: "203, 213, 225" },
  { id: "navratri", name: "Navratri", emoji: "💃", date: "September / October", primary: "#db2777", accent: "#fbbf24", glow: "244, 114, 182" },
  { id: "durga-puja", name: "Durga Puja", emoji: "🌺", date: "September / October", primary: "#dc2626", accent: "#fde047", glow: "248, 113, 113" },
  { id: "dussehra", name: "Dussehra", emoji: "🏹", date: "September / October", primary: "#b91c1c", accent: "#fbbf24", glow: "248, 113, 113" },
  { id: "karva-chauth", name: "Karva Chauth", emoji: "🌕", date: "October", primary: "#9d174d", accent: "#fbcfe8", glow: "244, 114, 182" },
  { id: "diwali", name: "Diwali", emoji: "🪔", date: "October / November", primary: "#d97706", accent: "#fde047", glow: "251, 191, 36" },
  { id: "bhai-dooj", name: "Bhai Dooj", emoji: "🎁", date: "October / November", primary: "#7c3aed", accent: "#fbbf24", glow: "192, 132, 252" },
  { id: "chhath-puja", name: "Chhath Puja", emoji: "🌅", date: "October / November", primary: "#ea580c", accent: "#fde68a", glow: "253, 186, 116" },
  { id: "guru-nanak-jayanti", name: "Guru Nanak Jayanti", emoji: "🪯", date: "November", primary: "#d97706", accent: "#fde047", glow: "251, 191, 36" },
  { id: "childrens-day", name: "Children's Day", emoji: "🧒", date: "November 14", primary: "#2563eb", accent: "#f472b6", glow: "96, 165, 250" },
  { id: "kargil-vijay-diwas", name: "Kargil Vijay Diwas", emoji: "🎖️", date: "July 26", primary: "#1d4ed8", accent: "#f97316", glow: "96, 165, 250" },
  { id: "indian-navy-day", name: "Indian Navy Day", emoji: "⚓", date: "December 4", primary: "#0369a1", accent: "#e0f2fe", glow: "56, 189, 248" },
  { id: "indian-army-day", name: "Indian Army Day", emoji: "🪖", date: "January 15", primary: "#15803d", accent: "#fbbf24", glow: "134, 239, 172" },
  { id: "indian-air-force-day", name: "Indian Air Force Day", emoji: "✈️", date: "October 8", primary: "#0369a1", accent: "#93c5fd", glow: "125, 211, 252" },
  // Global festivals and major days
  { id: "lunar-new-year", name: "Lunar New Year", emoji: "🧧", date: "January / February", primary: "#dc2626", accent: "#fbbf24", glow: "248, 113, 113" },
  { id: "australia-day", name: "Australia Day", emoji: "🦘", date: "January 26", primary: "#059669", accent: "#fde047", glow: "52, 211, 153" },
  { id: "waitangi-day", name: "Waitangi Day", emoji: "🇳🇿", date: "February 6", primary: "#0f766e", accent: "#fca5a5", glow: "45, 212, 191" },
  { id: "japan-foundation-day", name: "Japan Foundation Day", emoji: "🇯🇵", date: "February 11", primary: "#dc2626", accent: "#fecaca", glow: "248, 113, 113" },
  { id: "nowruz", name: "Nowruz", emoji: "🌷", date: "March 20–21", primary: "#16a34a", accent: "#f472b6", glow: "134, 239, 172" },
  { id: "world-health-day", name: "World Health Day", emoji: "🩺", date: "April 7", primary: "#0d9488", accent: "#99f6e4", glow: "94, 234, 212" },
  { id: "april-fools", name: "April Fools' Day", emoji: "🃏", date: "April 1", primary: "#7c3aed", accent: "#facc15", glow: "192, 132, 252" },
  { id: "earth-day", name: "Earth Day", emoji: "🌍", date: "April 22", primary: "#15803d", accent: "#38bdf8", glow: "74, 222, 128" },
  { id: "may-day", name: "Labour Day / May Day", emoji: "🛠️", date: "May 1", primary: "#dc2626", accent: "#fde047", glow: "248, 113, 113" },
  { id: "canada-day", name: "Canada Day", emoji: "🇨🇦", date: "July 1", primary: "#dc2626", accent: "#fecaca", glow: "248, 113, 113" },
  { id: "independence-day-us", name: "US Independence Day", emoji: "🇺🇸", date: "July 4", primary: "#1d4ed8", accent: "#f87171", glow: "96, 165, 250" },
  { id: "bastille-day", name: "Bastille Day", emoji: "🇫🇷", date: "July 14", primary: "#1d4ed8", accent: "#f87171", glow: "96, 165, 250" },
  { id: "independence-day-mx", name: "Mexico Independence Day", emoji: "🇲🇽", date: "September 16", primary: "#15803d", accent: "#f87171", glow: "74, 222, 128" },
  { id: "mid-autumn", name: "Mid-Autumn Festival", emoji: "🥮", date: "September / October", primary: "#ca8a04", accent: "#fde68a", glow: "250, 204, 21" },
  { id: "oktoberfest", name: "Oktoberfest", emoji: "🍺", date: "September / October", primary: "#0284c7", accent: "#facc15", glow: "56, 189, 248" },
  { id: "halloween", name: "Halloween", emoji: "🎃", date: "October 31", primary: "#ea580c", accent: "#a855f7", glow: "251, 146, 60" },
  { id: "thanksgiving", name: "Thanksgiving", emoji: "🦃", date: "November (US)", primary: "#b45309", accent: "#fbbf24", glow: "251, 191, 36" },
  { id: "black-friday", name: "Black Friday", emoji: "🛍️", date: "November", primary: "#334155", accent: "#38bdf8", glow: "56, 189, 248" },
  { id: "cyber-monday", name: "Cyber Monday", emoji: "💻", date: "November", primary: "#2563eb", accent: "#22d3ee", glow: "34, 211, 238" },
  { id: "songkran", name: "Songkran", emoji: "💦", date: "April 13–15", primary: "#0ea5e9", accent: "#a5f3fc", glow: "56, 189, 248" },
  { id: "vesak", name: "Vesak", emoji: "🏮", date: "May", primary: "#d97706", accent: "#fde68a", glow: "252, 211, 77" },
  { id: "kwanzaa", name: "Kwanzaa", emoji: "🕯️", date: "December 26–January 1", primary: "#dc2626", accent: "#22c55e", glow: "248, 113, 113" },
  { id: "hanukkah", name: "Hanukkah", emoji: "🕎", date: "November / December", primary: "#2563eb", accent: "#fbbf24", glow: "96, 165, 250" },
  { id: "christmas", name: "Christmas", emoji: "🎄", date: "December 25", primary: "#dc2626", accent: "#22c55e", glow: "248, 113, 113" },
  { id: "boxing-day", name: "Boxing Day", emoji: "🎁", date: "December 26", primary: "#b91c1c", accent: "#fde047", glow: "248, 113, 113" },
  { id: "new-years-eve", name: "New Year's Eve", emoji: "🥂", date: "December 31", primary: "#7c3aed", accent: "#fbbf24", glow: "251, 191, 36" },
  { id: "pride", name: "Pride Month", emoji: "🌈", date: "June", primary: "#ec4899", accent: "#38bdf8", glow: "244, 114, 182" },
  { id: "environment-day", name: "World Environment Day", emoji: "🌱", date: "June 5", primary: "#15803d", accent: "#86efac", glow: "74, 222, 128" },
  { id: "literacy-day", name: "International Literacy Day", emoji: "📖", date: "September 8", primary: "#7c3aed", accent: "#fde68a", glow: "196, 181, 253" },
  { id: "human-rights-day", name: "Human Rights Day", emoji: "🕊️", date: "December 10", primary: "#1d4ed8", accent: "#fde047", glow: "96, 165, 250" },
  { id: "ramadan", name: "Ramadan", emoji: "🌙", date: "Islamic calendar", primary: "#059669", accent: "#fde68a", glow: "52, 211, 153" },
  { id: "muharram", name: "Muharram", emoji: "🕌", date: "Islamic calendar", primary: "#0f766e", accent: "#99f6e4", glow: "45, 212, 191" },
  { id: "milad-un-nabi", name: "Milad un-Nabi", emoji: "🕌", date: "Islamic calendar", primary: "#15803d", accent: "#fde047", glow: "74, 222, 128" },
];

export function getFestivalTheme(themeId: string | undefined | null): FestivalTheme {
  return FESTIVAL_THEMES.find((t) => t.id === themeId) || FESTIVAL_THEMES[0];
}

export function applyFestivalTheme(themeId: string | undefined | null, bannerText?: string): void {
  if (typeof document === "undefined") return;
  const theme = getFestivalTheme(themeId);
  const root = document.documentElement;
  if (theme.id === "default") {
    root.removeAttribute("data-festival-theme");
    root.style.removeProperty("--festival-primary");
    root.style.removeProperty("--festival-accent");
    root.style.removeProperty("--festival-glow");
    root.style.removeProperty("--festival-banner-text");
    return;
  }
  root.setAttribute("data-festival-theme", theme.id);
  root.style.setProperty("--festival-primary", theme.primary);
  root.style.setProperty("--festival-accent", theme.accent);
  root.style.setProperty("--festival-glow", theme.glow);
  root.style.setProperty("--festival-banner-text", JSON.stringify(bannerText || `${theme.emoji} ${theme.name}`));
}
