export function withNext(path: string, next: string) {
  return `${path}?next=${encodeURIComponent(next)}`;
}

export function safeNext(next: unknown) {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") &&
    !/[\\\u0000-\u0020]/u.test(next) && !/^\/(?:s|api|auth\/callback)(?:\/|$)/u.test(next)
    ? next : "/";
}
