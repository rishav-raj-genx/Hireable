interface SkipLinkProps {
  targetId?: string;
  label?: string;
}

export function SkipLink({ targetId = 'main-content', label = 'Skip to main content' }: SkipLinkProps) {
  return (
    <a
      href={`#${targetId}`}
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-stone-100 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-stone-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
    >
      {label}
    </a>
  );
}
