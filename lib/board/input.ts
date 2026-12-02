export const reportReasons = {
  spam: "Spam",
  abuse: "Abuse or harassment",
  off_topic: "Off topic",
  other: "Other",
};

export const bugStatusLabels = { open: "Open", fixed: "Fixed", duplicate: "Duplicate" } as const;

export function boardDisplayNameParts(displayName: string) {
  const [name, ...roles] = displayName.split(" · ");
  const role = roles.join(" · ").replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  return { name, role };
}

export function boardDisplayName(displayName: string) {
  const { name, role } = boardDisplayNameParts(displayName);
  return name && role ? `${name} · ${role}` : displayName;
}

export const moderationActions = [
  "lock-category", "unlock-category", "pin-category", "unpin-category",
  "hide-post", "unhide-post", "delete-post", "lock", "unlock", "pin", "unpin",
  "hide-thread", "unhide-thread", "resolve-report", "dismiss-report",
  "approve-post", "remove-post", "approve-thread", "remove-thread", "set-status",
];

export const textLimits = {
  title: { min: 3, max: 150, label: "Title" },
  body: { min: 1, max: 10000, label: "Body" },
  details: { min: 0, max: 1000, label: "Details" },
} as const;

export function stripBidiControls(value: string) {
  return value.replace(/[\u202a-\u202e\u2066-\u2069]/gu, "");
}

function stripDefaultIgnorables(value: string) {
  return value.replace(/\p{Default_Ignorable_Code_Point}/gu, "");
}

export function normalizeTitle(value: string) {
  return stripDefaultIgnorables(value).replace(/\p{Cc}+/gu, " ").replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
}

export type TextField = keyof typeof textLimits;

export function textLength(value: string) {
  return Array.from(value.trim()).length;
}

export function hasVisibleBoardText(value: string) {
  return /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{M}]/u.test(value);
}

export function textFieldLength(field: TextField, value: string) {
  return textLength(field === "title" ? normalizeTitle(value) : field === "details" ? value : stripBidiControls(value));
}

export function textError(field: TextField, value: unknown) {
  const { label, min, max } = textLimits[field];
  if (typeof value !== "string" || (field !== "title" && /\u0000/u.test(value)) || !value.isWellFormed()) {
    return `${label} must be valid text.`;
  }
  const cleaned = field === "title" ? normalizeTitle(value) : field === "details" ? value : stripBidiControls(value);
  const length = textLength(cleaned);
  if (field === "body" && !hasVisibleBoardText(value)) return "Body is required.";
  if (length < min || (field === "title" && !hasVisibleBoardText(cleaned))) return `${label} must have at least ${min} characters.`;
  if (length > max) return `${label} must have at most ${max.toLocaleString("en-US")} characters.`;
  return null;
}

export const isUuid = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id);

export function parsePage(value?: string | null) {
  if (value == null) return 1;
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 10000 ? Number(value) : null;
}

export function postLink(thread: string, post: string) {
  return `/t/${thread}/?post=${post}#post-${post}`;
}

export function smartQuotes(value: string, previous = "") {
  return value.replace(/["']/g, (quote: string, index: number) => {
    const before = index > 0 ? value[index - 1] : previous;
    const after = value[index + 1];
    const canOpen = !after || !/[\s.,!?;:)}\]]/u.test(after);
    if (quote === "'") {
      const opening = !before || /[\s([{—–"“]/u.test(before);
      return opening && canOpen ? "‘" : "’";
    }
    if (!before) return "“";
    const opening = /[\s([{—–]/u.test(before);
    return opening && canOpen ? "“" : "”";
  });
}
export function searchTerm(value?: string | string[]) {
  return typeof value === "string" && !value.includes("\0") ? Array.from(value.trim()).slice(0, 200).join("") : "";
}
