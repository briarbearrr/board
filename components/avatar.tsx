type Props = { name?: string; src?: string | null; className?: string; label?: string; size?: number };

export function Avatar({ name, src, className, label, size = 36 }: Props) {
  if (src && /^https?:\/\//i.test(src)) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" referrerPolicy="no-referrer" width={size} height={size} className={className ?? "avatar"} />;
  }
  return <span aria-hidden="true" className={className ?? "avatar"} style={{ width: size, height: size }}>{(name ?? label ?? "?").slice(0, 1).toUpperCase()}</span>;
}
