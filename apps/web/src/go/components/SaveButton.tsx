import { Bookmark } from 'lucide-react';
import { IconButton } from '../../ui';
import { cx } from '../../lib/format';
import { toggleSaved, useSaved } from '../saved';

export function SaveButton({ id, name, className }: { id: string; name: string; className?: string }) {
  const on = useSaved().has(id);
  return (
    <IconButton label={`Save ${name}`} aria-pressed={on} className={className} onClick={() => toggleSaved(id)}>
      <Bookmark className={cx('h-5 w-5', on && 'fill-ax-green-text text-ax-green-text')} aria-hidden />
    </IconButton>
  );
}
