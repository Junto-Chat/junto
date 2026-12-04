// The "Changes" icon (lucide folder-code) in brand colours: the folder in navy (cream on dark, like the
// logo letters, via currentColor) and the <> in orange. Used as the avatar of "Workspace changed" posts.
export function ChangesMark({ className = 'size-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z" />
      <path d="M10 10.5 8 13l2 2.5" className="stroke-brand" />
      <path d="m14 10.5 2 2.5-2 2.5" className="stroke-brand" />
    </svg>
  );
}
