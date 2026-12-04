import type { Table } from '@junto/shared';
import { cn } from '../../lib/cn';
import { SeatsMark } from '../brand/Logo';

/**
 * A table's icon (ADR 0041): its uploaded image, or the default seats mark. `className` sizes it
 * (e.g. `size-[1em]`); the mark's own colour classes go in `markClassName`.
 */
export function TableIcon({
  table,
  className,
  markClassName,
}: {
  table: Pick<Table, 'icon'>;
  className?: string;
  markClassName?: string;
}) {
  if (table.icon) {
    return (
      <img
        src={table.icon}
        alt=""
        aria-hidden
        draggable={false}
        className={cn('shrink-0 rounded-[3px] object-contain', className)}
      />
    );
  }
  return <SeatsMark className={cn('shrink-0 overflow-visible', className, markClassName)} />;
}
