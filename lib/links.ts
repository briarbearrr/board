export function externalAnchorProps(href: string, rel = "noopener", options = { newTab: true }) {
  return /^(?:https?:)?\/\//i.test(href) && options.newTab ? { target: "_blank", rel } : {};
}
