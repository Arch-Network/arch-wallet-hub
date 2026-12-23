import type { ReactNode } from "react";

interface Props {
  href: string;
  className?: string;
  onClick?: () => void;
  children: ReactNode;
}

export function ExternalLink({ href, className, onClick, children }: Props) {
  return (
    <a href={href} className={className} onClick={onClick} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
