export function profilePath(handle: string) {
  return `/u/${encodeURIComponent(handle)}/`;
}
